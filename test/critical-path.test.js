/**
 * Critical path: only resolved provider edges may order rows, estimated nodes
 * are flagged, and a row without providers ends the chain at itself.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { analyzeCriticalPath, buildEdges, criticalChain, scheduleOf } from '../lib/critical-path.js'
import { rowTiming } from '../lib/rows.js'

/**
 * Build a row with an exact window.
 * @param {string} id - row id.
 * @param {number} mount - relative mount time.
 * @param {number} start - relative apply start.
 * @param {number} end - relative apply end.
 * @param {string} [precision] - precision tier.
 * @param {string[]} [inject] - service names the row required.
 * @returns {object} the row.
 */
function row(id, mount, start, end, precision = 'exact', inject = []) {
  return { id, name: id, short: id, status: 'ok', precision, mountAt: mount, applyStartAt: start, applyEndAt: end, inject }
}

test('buildEdges drops self edges and duplicates', () => {
  const edges = buildEdges([
    { consumerId: 'b', providerId: 'a', service: 'session' },
    { consumerId: 'b', providerId: 'a', service: 'session' },
    { consumerId: 'a', providerId: 'a', service: 'loop' },
  ])
  assert.deepEqual([...edges.keys()], ['b'])
  assert.deepEqual(edges.get('b'), [{ id: 'a', service: 'session' }])
})

test('the chain walks resolved providers from the last row to the first', () => {
  const rows = [row('a', 0, 10, 50), row('b', 40, 55, 60), row('c', 58, 70, 100)]
  const edges = buildEdges([
    { consumerId: 'b', providerId: 'a', service: 'svc-a' },
    { consumerId: 'c', providerId: 'b', service: 'svc-b' },
  ])
  const result = criticalChain(rows, edges)
  assert.deepEqual(result.chain, ['c', 'b', 'a'])
  assert.equal(result.estimated, false)
  assert.equal(result.terminal, 'c')
})

test('a row with no resolved provider ends the chain at itself (no time backtracking)', () => {
  // `b` starts after `a` ends, but nothing proves `a` caused it.
  const rows = [row('a', 0, 1, 20), row('b', 90, 100, 120)]
  const result = criticalChain(rows, new Map())
  assert.deepEqual(result.chain, ['b'])
  assert.match(result.reasons.join(' '), /no resolved provider/)
})

test('a provider that finished after the consumer start is not a chain edge', () => {
  const rows = [row('a', 0, 10, 65), row('b', 50, 60, 70)]
  const edges = buildEdges([{ consumerId: 'b', providerId: 'a', service: 'svc' }])
  const result = criticalChain(rows, edges)
  assert.deepEqual(result.chain, ['b'])
})

test('an estimated row on the chain marks the whole chain as estimated', () => {
  const rows = [
    row('a', 0, 10, 50, 'estimated'),
    row('b', 40, 55, 70),
  ]
  const edges = buildEdges([{ consumerId: 'b', providerId: 'a', service: 'svc' }])
  const result = criticalChain(rows, edges)
  assert.deepEqual(result.chain, ['b', 'a'])
  assert.equal(result.estimated, true)
  assert.match(result.reasons.join(' '), /estimate/)
})

test('a cyclic provider pair cannot be followed, so the walk terminates', () => {
  // Both rows claim the other provides a service, but neither can end before
  // the other starts — the ordering filter alone breaks the cycle.
  const rows = [row('a', 0, 10, 50), row('b', 0, 5, 45)]
  const edges = buildEdges([
    { consumerId: 'a', providerId: 'b', service: 'x' },
    { consumerId: 'b', providerId: 'a', service: 'y' },
  ])
  const result = criticalChain(rows, edges)
  assert.deepEqual(result.chain, ['a'])
  assert.equal(result.estimated, false)
})

test('an empty boot resolves to nothing rather than throwing', () => {
  const result = criticalChain([], new Map())
  assert.deepEqual(result.chain, [])
  assert.equal(result.terminal, null)
})

test('scheduleOf measures slack against the latest provider end', () => {
  const consumer = row('c', 0, 60, 90)
  const early = row('a', 0, 1, 20)
  const late = row('b', 0, 30, 58)
  assert.deepEqual(scheduleOf(consumer, [early, late]), { earliest: 58, slack: 2 })
})

test('analyzeCriticalPath returns flags for every row, chain members first', () => {
  const rows = [row('a', 0, 10, 50), row('b', 40, 55, 70), row('c', 0, 1, 5)]
  const analysis = analyzeCriticalPath(rows, [{ consumerId: 'b', providerId: 'a', service: 'svc' }])
  assert.deepEqual(analysis.chain, ['b', 'a'])
  assert.deepEqual(analysis.flags.get('a'), { critical: true, position: 1 })
  assert.deepEqual(analysis.flags.get('c'), { critical: false, position: -1 })
})

test('rowTiming feeds the chain with ranged starts for a settled early row', () => {
  const settled = { id: 'x', name: 'x', short: 'x', status: 'ok', precision: 'estimated', mountRange: [10, 40], applyStartRange: [10, 40], applyEndRange: [10, 40] }
  const timing = rowTiming(settled)
  assert.equal(timing.startAt, null)
  assert.deepEqual(timing.startRange, [10, 40])
  assert.equal(timing.ownMs, null)
  assert.deepEqual(timing.ownRange, { min: 0, max: 30 })
})