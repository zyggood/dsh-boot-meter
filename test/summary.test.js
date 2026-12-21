/**
 * Summaries: quantiles, regression verdicts, ranking and per-plugin history.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { compareToBaseline, listEntryOf, median, pluginHistory, quantile, statsOf, topRows } from '../lib/summary.js'

/**
 * Build an exact row.
 * @param {string} id - row id.
 * @param {number} own - own duration in milliseconds.
 * @param {number} [wait] - waiting duration.
 * @returns {object} the row.
 */
function row(id, own, wait = 0) {
  return {
    id,
    name: `@deepseek-ai/${id}`,
    short: id,
    status: 'ok',
    precision: 'exact',
    mountAt: 10,
    applyStartAt: 10 + wait,
    applyEndAt: 10 + wait + own,
  }
}

test('quantiles are linear-interpolated and empty-safe', () => {
  assert.equal(median([]), null)
  assert.equal(median([5]), 5)
  assert.equal(median([1, 2, 3, 4]), 2.5)
  assert.equal(quantile([1, 2, 3, 4, 5], 0.9), 4.6)
  assert.equal(quantile([1, 2, 3], 2), 3)
})

test('statsOf reports count, bounds, mean, median and p90', () => {
  assert.equal(statsOf([]), null)
  assert.deepEqual(statsOf([10, 20, 30]), { count: 3, min: 10, max: 30, mean: 20, median: 20, p90: 28 })
})

test('compareToBaseline distinguishes older, same, slower and regression', () => {
  assert.equal(compareToBaseline(200, 100, 1.5).verdict, 'regression')
  assert.equal(compareToBaseline(120, 100, 1.5).verdict, 'slower')
  assert.equal(compareToBaseline(100, 100, 1.5).verdict, 'same')
  assert.equal(compareToBaseline(90, 100, 1.5).verdict, 'faster')
  assert.equal(compareToBaseline(200, 0, 1.5), null)
  assert.equal(compareToBaseline(null, 100, 1.5), null)
})

test('topRows ranks by own work by default and skips disabled rows', () => {
  const rows = [row('slow', 300), row('fast', 10), { id: 'off', name: 'off', short: 'off', status: 'disabled' }]
  const top = topRows(rows, { limit: 2 })
  assert.deepEqual(top.map(entry => entry.id), ['slow', 'fast'])
  assert.equal(top[0].value, 300)
})

test('topRows can rank by total time instead', () => {
  const rows = [row('waiter', 5, 300), row('worker', 100, 0)]
  const top = topRows(rows, { by: 'total', limit: 2 })
  assert.deepEqual(top.map(entry => entry.id), ['waiter', 'worker'])
  assert.equal(top[0].value, 305)
})

test('pluginHistory collects one point per boot and detects a regression', () => {
  const records = [
    { bootId: 'b3', startedAt: '2026-12-21T02:00:00.000Z', phases: { ready: 900 }, rows: [row('x', 400)] },
    { bootId: 'b2', startedAt: '2026-12-21T01:00:00.000Z', phases: { ready: 800 }, rows: [row('x', 100)] },
    { bootId: 'b1', startedAt: '2026-12-21T00:00:00.000Z', phases: { ready: 700 }, rows: [row('x', 100)] },
  ]
  const history = pluginHistory(records, 'x', 1.5)
  assert.equal(history.points.length, 3)
  assert.deepEqual(history.points.map(point => point.ownMs), [100, 100, 400])
  assert.equal(history.stats.median, 100)
  assert.equal(history.regression.verdict, 'regression')
})

test('pluginHistory respects a custom regressionRatio', () => {
  const records = [
    { bootId: 'b3', startedAt: '2026-12-21T02:00:00.000Z', phases: { ready: 900 }, rows: [row('x', 180)] },
    { bootId: 'b2', startedAt: '2026-12-21T01:00:00.000Z', phases: { ready: 800 }, rows: [row('x', 100)] },
    { bootId: 'b1', startedAt: '2026-12-21T00:00:00.000Z', phases: { ready: 700 }, rows: [row('x', 100)] },
  ]
  assert.equal(pluginHistory(records, 'x', 1.5).regression.verdict, 'regression')
  assert.equal(pluginHistory(records, 'x', 2.0).regression.verdict, 'slower')
  assert.equal(pluginHistory(records, 'x').regression.verdict, 'regression')
})

test('pluginHistory matches by module name and reports no history honestly', () => {
  const records = [{ bootId: 'b1', startedAt: '2026-12-21T00:00:00.000Z', phases: { ready: 500 }, rows: [row('x', 10)] }]
  assert.ok(pluginHistory(records, '@deepseek-ai/x') !== null)
  assert.equal(pluginHistory(records, 'nope'), null)
})

test('listEntryOf strips rows but keeps the numbers the list needs', () => {
  const record = {
    bootId: 'b', startedAt: 's', dsh: '0.3.0', profile: 'web', platform: 'win32', node: '24', electron: null,
    totalMs: 100, phases: { ready: 100 }, counts: { total: 2 }, precision: 'exact', overheadMs: 1,
    finalizeMs: 2, blindWindowMs: 3, criticalPath: ['a'], criticalEstimated: false, rows: [{ id: 'a' }],
  }
  const entry = listEntryOf(record)
  assert.equal(entry.rows, undefined)
  assert.equal(entry.totalMs, 100)
  assert.deepEqual(entry.criticalPath, ['a'])
})