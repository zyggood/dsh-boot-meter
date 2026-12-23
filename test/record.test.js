/**
 * Record assembly: counts, worst precision, blind window, stored rows and the
 * append-only patch that reports a later interface-ready moment.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { applyPatch, buildBootRecord, makeBootId, storedRow } from '../lib/record.js'

const CLOCK = { timeOrigin: Date.UTC(2026, 11, 21, 2, 53, 18, 123), relative: () => 0, epoch: () => 0 }

/**
 * Build an exact row.
 * @param {string} id - row id.
 * @param {number} own - own duration.
 * @returns {object} the row.
 */
function row(id, own) {
  return { id, name: `@deepseek-ai/${id}`, short: id, status: 'ok', precision: 'exact', mountAt: 10, applyStartAt: 10, applyEndAt: 10 + own, inject: ['svc'] }
}

test('makeBootId sorts by time and carries the profile', () => {
  const id = makeBootId(Date.UTC(2026, 11, 21, 2, 53, 18, 123), 'web')
  assert.match(id, /^20261221T0253181\d\dZ-web-[0-9a-f]{4}$/)
})

test('storedRow keeps timings and drops empty decoration', () => {
  const stored = storedRow(row('a', 12))
  assert.equal(stored.ownMs, 12)
  assert.equal(stored.totalMs, 12)
  assert.deepEqual(stored.inject, ['svc'])
  const disabled = storedRow({ id: 'off', name: 'off', short: 'off', status: 'disabled', precision: 'exact', mountAt: 4 })
  assert.deepEqual(disabled, { id: 'off', name: 'off', short: 'off', status: 'disabled' })
})

test('buildBootRecord joins phases, counts, precision and the slowest three', () => {
  const record = buildBootRecord({
    bootId: 'b1',
    clock: CLOCK,
    env: { dsh: '0.3.0-rc.4', profile: 'web', platform: 'win32', arch: 'x64', node: '24.22.3', electron: null },
    phases: { loaderStart: 498.7, observedFrom: 3083.8, ready: 8178.5, interfaceReadyAt: null },
    rows: [row('a', 300), row('b', 20), row('c', 5), row('d', 90)],
    critical: { chain: ['a'], estimated: false, reasons: [] },
    overheadMs: 1.4,
    finalizeMs: 2.2,
    warnings: [],
  })
  assert.equal(record.schema, 1)
  assert.equal(record.kind, 'boot')
  assert.equal(record.totalMs, 8178.5)
  assert.equal(record.phases.ready, 8178.5)
  assert.equal(record.phases.shellPreHostMs, null)
  assert.equal(record.blindWindowMs, 2585.1)
  assert.equal(record.counts.ok, 4)
  assert.equal(record.precision, 'exact')
  assert.deepEqual(record.criticalPath, ['a'])
  assert.deepEqual(record.slowest.map(entry => entry.id), ['a', 'd', 'b'])
  assert.equal(record.startedAt, '2026-12-21T02:53:18.123Z')
  assert.deepEqual(record.notes, [])
})

test('an estimated row makes the record say so', () => {
  const estimated = { id: 'e', name: 'e', short: 'e', status: 'ok', precision: 'estimated', mountRange: [1, 2], applyStartRange: [1, 2], applyEndRange: [1, 2] }
  const record = buildBootRecord({
    bootId: 'b2',
    clock: CLOCK,
    env: { dsh: null, profile: null, platform: 'linux', arch: 'arm64', node: '24.0.0', electron: '44.0.0' },
    phases: { loaderStart: null, observedFrom: 10, ready: 20, interfaceReadyAt: null },
    rows: [row('a', 10), estimated],
    critical: { chain: ['a', 'e'], estimated: true, reasons: [] },
    overheadMs: 0.2,
    finalizeMs: 0.1,
    warnings: ['config is not an object; using defaults'],
  })
  assert.equal(record.precision, 'estimated')
  assert.equal(record.blindWindowMs, null)
  assert.equal(record.criticalEstimated, true)
  assert.equal(record.notes.length, 3)
  assert.equal(record.phases.loaderStart, null)
})

test('buildBootRecord stores rounded shellPreHostMs when provided', () => {
  const record = buildBootRecord({
    bootId: 'b3',
    clock: CLOCK,
    env: { dsh: '0.3.0-rc.4', profile: 'desktop', platform: 'win32', arch: 'x64', node: '24.22.3', electron: '44.11.5' },
    phases: { shellPreHostMs: 5063.44, loaderStart: 600, observedFrom: 3000, ready: 12000, interfaceReadyAt: null },
    rows: [row('a', 100)],
    critical: { chain: ['a'], estimated: false, reasons: [] },
    overheadMs: 1,
    finalizeMs: 2,
    warnings: [],
  })
  assert.equal(record.phases.shellPreHostMs, 5063.4)
})

test('applyPatch merges shellPreHostMs and preserves the first interfaceReadyAt', () => {
  const record = { bootId: 'b', phases: { ready: 100, interfaceReadyAt: null, shellPreHostMs: null } }
  const first = applyPatch(record, { bootId: 'b', interfaceReadyAt: 8123.456, surface: 'desktop' })
  assert.equal(first.phases.interfaceReadyAt, 8123.5)
  assert.equal(first.surface, 'desktop')
  assert.equal(record.phases.interfaceReadyAt, null, 'the original record is not mutated')

  const second = applyPatch(first, { bootId: 'b', interfaceReadyAt: 27473, surface: 'web' })
  assert.equal(second.phases.interfaceReadyAt, 8123.5, 'first window-ready timestamp must be preserved')
  assert.equal(second.surface, 'desktop', 'first surface must be preserved')

  const withShell = applyPatch(second, { bootId: 'b', shellPreHostMs: 5063.78 })
  assert.equal(withShell.phases.shellPreHostMs, 5063.8)
  assert.equal(withShell.phases.interfaceReadyAt, 8123.5)

  assert.equal(applyPatch(record, { bootId: 'other', interfaceReadyAt: 1 }), record)
})