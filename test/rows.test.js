/**
 * Row state machine: the three precision tiers, the LOADING/PENDING takeover,
 * and the split between "waiting for dependencies" and "own work".
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FIBER_STATE,
  countRows,
  errorSummaryOf,
  finalizeRow,
  observeApplyEnd,
  observeApplyStart,
  observeMount,
  ownCostOf,
  rowFromEntry,
  rowTiming,
  shortNameOf,
  totalCostOf,
  worstPrecision,
} from '../lib/rows.js'

const OBSERVER = 1000
const LOADER_START = 200

/**
 * Build a Loader-entry double.
 * @param {string} id - entry id.
 * @param {object} [options] - fiber shape.
 * @returns {object} the double.
 */
function entry(id, options = {}) {
  const { name = `@deepseek-ai/${id}`, disabled = false, state, uid, inject = [], error } = options
  const fiber = state === undefined ? undefined : {
    state,
    uid,
    inject: Object.fromEntries(inject.map(service => [service, {}])),
    _error: error,
  }
  return { id, options: { name }, disabled, fiber }
}

const context = { observerAt: OBSERVER, loaderStart: LOADER_START }

test('shortNameOf drops the scope and keeps the package name', () => {
  assert.equal(shortNameOf('@deepseek-ai/dsh-rea-mcp'), 'dsh-rea-mcp')
  assert.equal(shortNameOf('dsh-boot-meter'), 'dsh-boot-meter')
  assert.equal(shortNameOf(''), 'unknown')
})

test('a disabled row is stored as three fields and nothing else', () => {
  const row = rowFromEntry(entry('include:off', { disabled: true, state: FIBER_STATE.ACTIVE }), context)
  assert.deepEqual(row, { id: 'include:off', name: '@deepseek-ai/include:off', short: 'include:off', status: 'disabled' })
  assert.equal(row.precision, undefined)
})

test('a row with no fiber yet is pending and not yet timed', () => {
  const row = rowFromEntry(entry('include:later'), context)
  assert.equal(row.status, 'pending')
  assert.equal(row.precision, 'exact')
  assert.equal(row.mountAt, undefined)
})

test('a row that already settled is estimated on both ends', () => {
  const row = rowFromEntry(entry('include:early', { state: FIBER_STATE.ACTIVE, uid: 12 }), context)
  assert.equal(row.status, 'ok')
  assert.equal(row.precision, 'estimated')
  assert.deepEqual(row.mountRange, [LOADER_START, OBSERVER])
  assert.deepEqual(row.applyStartRange, [LOADER_START, OBSERVER])
  assert.deepEqual(row.applyEndRange, [LOADER_START, OBSERVER])
  assert.equal(row.uid, 12)
})

test('a failed early row keeps its error summary inside the bound', () => {
  const row = rowFromEntry(entry('include:bad', {
    state: FIBER_STATE.FAILED,
    error: { name: 'TypeError', message: 'invalid config: keep must be a number' },
  }), context)
  assert.equal(row.status, 'failed')
  assert.equal(row.error, 'TypeError: invalid config: keep must be a number')
})

test('errorSummaryOf truncates a long error and tolerates a missing one', () => {
  const long = errorSummaryOf({ _error: { name: 'Error', message: 'x'.repeat(400) } })
  assert.equal(long.length, 200)
  assert.ok(long.endsWith('...'))
  assert.equal(errorSummaryOf({}), undefined)
})

test('a row still LOADING when the observer mounts is taken over, not finished', () => {
  const row = rowFromEntry(entry('include:include', { state: FIBER_STATE.LOADING, uid: 4 }), context)
  assert.equal(row.precision, 'partial')
  assert.equal(row.takeover, 'loading')
  assert.deepEqual(row.mountRange, [LOADER_START, OBSERVER])
  assert.equal(row.applyStartAt, undefined)
  assert.equal(row.applyEndAt, undefined)
})

test('taking over a LOADING row still records an exact end and a ranged own time', () => {
  const row = rowFromEntry(entry('include:include', { state: FIBER_STATE.LOADING }), {
    observerAt: 80,
    loaderStart: 10,
  })
  observeApplyEnd(row, 900, false)
  assert.equal(row.applyEndAt, 900)
  const timing = rowTiming(row)
  assert.equal(timing.ownMs, null)
  assert.deepEqual(timing.ownRange, { min: 820, max: 890 })
  assert.equal(ownCostOf(row), 890)
})

test('a row still PENDING when the observer mounts becomes exact once it starts', () => {
  const row = rowFromEntry(entry('include:waiting', { state: FIBER_STATE.PENDING }), context)
  assert.equal(row.precision, 'partial')
  assert.equal(row.takeover, 'pending')
  observeApplyStart(row, 300)
  observeApplyEnd(row, 340, false)
  const timing = rowTiming(row)
  assert.equal(timing.applyAt, 300)
  assert.equal(timing.ownMs, 40)
  assert.equal(timing.waitMs, null, 'the mount side is a range, so waiting stays a range')
  assert.deepEqual(timing.waitRange, { min: 0, max: 100 })
})

test('a fully observed row splits waiting from own work exactly', () => {
  const row = { id: 'x', name: 'x', short: 'x', status: 'pending', precision: 'exact' }
  observeMount(row, 10)
  observeApplyStart(row, 16)
  observeApplyEnd(row, 26, false)
  const timing = rowTiming(row)
  assert.equal(timing.waitMs, 6)
  assert.equal(timing.ownMs, 10)
  assert.equal(timing.totalMs, 16)
  assert.equal(ownCostOf(row), 10)
  assert.equal(totalCostOf(row), 16)
})

test('finalizeRow marks a row that never mounted as failed, not active', () => {
  const row = rowFromEntry(entry('include:missing'), context)
  finalizeRow(row, 500)
  assert.equal(row.status, 'failed')
  assert.match(row.error, /no fiber/)
})

test('finalizeRow marks a mounted-but-never-started row inactive with a wait bound', () => {
  const row = { id: 'x', name: 'x', short: 'x', status: 'pending', precision: 'exact', mountAt: 100 }
  finalizeRow(row, 500)
  assert.equal(row.status, 'inactive')
  assert.deepEqual(row.waitRange, { min: 0, max: 400 })
  assert.equal(rowTiming(row).waitMs, null)
})

test('finalizeRow reports a row still loading at readiness instead of dropping it', () => {
  const row = { id: 'x', name: 'x', short: 'x', status: 'pending', precision: 'exact', mountAt: 100, applyStartAt: 200 }
  finalizeRow(row, 500)
  assert.equal(row.status, 'inactive')
  assert.match(row.note, /still loading/)
  assert.equal(row.precision, 'exact')
})

test('countRows and worstPrecision summarize a mixed boot', () => {
  const rows = [
    { status: 'ok', precision: 'exact' },
    { status: 'ok', precision: 'partial' },
    { status: 'failed', precision: 'estimated' },
    { status: 'disabled' },
    { status: 'inactive', precision: 'partial' },
  ]
  const counts = countRows(rows)
  assert.deepEqual(counts, {
    total: 5, ok: 2, failed: 1, inactive: 1, disabled: 1, exact: 1, partial: 2, estimated: 1,
  })
  assert.equal(worstPrecision(rows), 'estimated')
})

test('waitRange for an estimated or LOADING-takeover row spans the full observer window', () => {
  const settled = rowFromEntry(entry('include:early', { state: FIBER_STATE.ACTIVE }), context)
  assert.deepEqual(rowTiming(settled).waitRange, { min: 0, max: OBSERVER - LOADER_START })

  const loading = rowFromEntry(entry('include:loading', { state: FIBER_STATE.LOADING }), context)
  observeApplyEnd(loading, OBSERVER + 50, false)
  assert.deepEqual(rowTiming(loading).waitRange, { min: 0, max: OBSERVER - LOADER_START })
})
