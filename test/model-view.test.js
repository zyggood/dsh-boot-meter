/**
 * The scope filter and the row ordering the dashboard offers.
 *
 * These are pure list operations, so they can be asserted without a DOM: the
 * regression they guard against is a filter that hides the wrong rows, or a
 * sort that leaves the labels and the bars in different orders.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  bootBreakdown,
  inScope,
  markdownReport,
  perceivedTotalMs,
  postReadyMs,
  scopeOf,
  shellPreHostMs,
  sortRows,
  waterfallRows,
  windowReadyMs,
} from '../client/model.ts'

/** Minimum row shape the ordering helpers read. */
function row(overrides) {
  return {
    id: 'row',
    name: '@deepseek-ai/dsh-base',
    short: 'dsh-base',
    status: 'ok',
    precision: 'exact',
    mountAt: 0,
    applyStartAt: 10,
    applyEndAt: 20,
    ownMs: 10,
    waitMs: 10,
    ...overrides,
  }
}

test('scopeOf reads the package scope, not the install location', () => {
  assert.equal(scopeOf(row({ name: '@deepseek-ai/dsh-base' })), 'official')
  assert.equal(scopeOf(row({ name: 'dsh-tier' })), 'third')
  assert.equal(scopeOf(row({ name: 'file:/plugins/dsh-boot-meter' })), 'third')
  assert.equal(scopeOf(row({ name: '' })), 'third')
})

test('scopeOf keeps cordis framework rows on the official side', () => {
  assert.equal(scopeOf(row({ name: 'cordis:include', short: 'cordis:include' })), 'official')
  assert.equal(scopeOf(row({ name: 'cordis:group', short: 'cordis:group' })), 'official')
  assert.equal(scopeOf(row({ name: 'cordis' })), 'official')
  assert.equal(scopeOf(row({ name: 'cordis-community-thing' })), 'third')
})

test('inScope keeps every row for all and one family otherwise', () => {
  const official = row({ id: 'official' })
  const third = row({ id: 'third', name: 'dsh-boot-meter', short: 'dsh-boot-meter' })
  assert.deepEqual([official, third].filter(entry => inScope(entry, 'all')).map(entry => entry.id), ['official', 'third'])
  assert.deepEqual([official, third].filter(entry => inScope(entry, 'official')).map(entry => entry.id), ['official'])
  assert.deepEqual([official, third].filter(entry => inScope(entry, 'third')).map(entry => entry.id), ['third'])
})

test('waterfallRows drops disabled rows, unfinished rows and other scopes', () => {
  const rows = [
    row({ id: 'disabled', status: 'disabled' }),
    row({ id: 'unfinished', applyEndAt: undefined, applyEndRange: undefined }),
    row({ id: 'third', name: 'dsh-boot-meter', mountAt: 2 }),
    row({ id: 'official', mountAt: 1 }),
  ]
  assert.deepEqual(waterfallRows(rows).map(entry => entry.id), ['official', 'third'])
  assert.deepEqual(waterfallRows(rows, { scope: 'official' }).map(entry => entry.id), ['official'])
  assert.deepEqual(waterfallRows(rows, { scope: 'third' }).map(entry => entry.id), ['third'])
})

test('boot order sorts by mount time, then by heavier own work', () => {
  const rows = [
    row({ id: 'late', mountAt: 30, ownMs: 1 }),
    row({ id: 'early-light', mountAt: 10, ownMs: 2 }),
    row({ id: 'early-heavy', mountAt: 10, ownMs: 9 }),
  ]
  assert.deepEqual(sortRows(rows, 'boot').map(entry => entry.id), ['early-heavy', 'early-light', 'late'])
})

test('own and total orders rank the costliest row first', () => {
  const rows = [
    row({ id: 'long-own', ownMs: 40, totalMs: 40 }),
    row({ id: 'long-total', ownMs: 5, totalMs: 90 }),
    row({ id: 'middle', ownMs: 20, totalMs: 20 }),
  ]
  assert.deepEqual(sortRows(rows, 'own').map(entry => entry.id), ['long-own', 'middle', 'long-total'])
  assert.deepEqual(sortRows(rows, 'total').map(entry => entry.id), ['long-total', 'long-own', 'middle'])
})

test('wait order puts rows that waited longest first and unknown waits last', () => {
  const rows = [
    row({ id: 'no-wait', waitMs: undefined, waitRange: undefined }),
    row({ id: 'short-wait', waitMs: 2 }),
    row({ id: 'long-wait', waitMs: 30 }),
  ]
  assert.deepEqual(sortRows(rows, 'wait').map(entry => entry.id), ['long-wait', 'short-wait', 'no-wait'])
})

test('name order is stable for equal labels', () => {
  const rows = [
    row({ id: 'z', short: 'zeta', mountAt: 20 }),
    row({ id: 'a', short: 'alpha', mountAt: 30 }),
    row({ id: 'a-earlier', short: 'alpha', mountAt: 10 }),
  ]
  assert.deepEqual(sortRows(rows, 'name').map(entry => entry.id), ['a-earlier', 'a', 'z'])
})

test('perceived boot breakdown handles desktop, web, and legacy records', () => {
  const desktop = {
    totalMs: 12092.5,
    phases: { shellPreHostMs: 5063.3, loaderStart: 664.6, observedFrom: 3797.7, ready: 12092.5, interfaceReadyAt: 14008.7 },
  }
  assert.equal(shellPreHostMs(desktop), 5063.3)
  assert.equal(windowReadyMs(desktop), 14008.7)
  assert.equal(postReadyMs(desktop), 1916.2)
  assert.equal(perceivedTotalMs(desktop), 19072)
  assert.deepEqual(bootBreakdown(desktop), {
    shellMs: 5063.3,
    hostMs: 12092.5,
    windowMs: 1916.2,
    perceivedMs: 19072,
  })

  const web = {
    totalMs: 8000,
    phases: { loaderStart: 500, observedFrom: 2500, ready: 8000, interfaceReadyAt: 8500 },
  }
  assert.deepEqual(bootBreakdown(web), {
    shellMs: null,
    hostMs: 8000,
    windowMs: 500,
    perceivedMs: 8500,
  })

  const legacy = {
    totalMs: 9000,
    phases: { loaderStart: 500, observedFrom: 2500, ready: 9000, interfaceReadyAt: null },
  }
  assert.equal(perceivedTotalMs(legacy), null)

  const lateVisit = {
    totalMs: 9000,
    phases: { loaderStart: 500, observedFrom: 2500, ready: 9000, interfaceReadyAt: 95_000 },
  }
  assert.equal(windowReadyMs(lateVisit), null)
  assert.equal(perceivedTotalMs(lateVisit), null)

  const report = markdownReport(
    {
      kind: 'boot',
      schema: 1,
      bootId: 'b1',
      startedAt: '2026-12-23T07:40:57.451Z',
      dsh: '0.3.0-rc.4',
      profile: 'desktop',
      platform: 'win32',
      arch: 'x64',
      node: '24',
      electron: '44',
      counts: { ok: 1, total: 1, failed: 0, exact: 1, partial: 0, estimated: 0 },
      precision: 'exact',
      overheadMs: 5.6,
      finalizeMs: 242.2,
      blindWindowMs: 3133.1,
      criticalPath: ['include:rea-mcp'],
      criticalEstimated: false,
      slowest: [],
      notes: [],
      rows: [row({ id: 'include:rea-mcp', ownMs: 7300, totalMs: 7350 })],
      ...desktop,
    },
    key => key,
    300,
  )
  assert.match(report, /kpi\.perceived: \*\*19\.07s\*\*/)
  assert.match(report, /breakdown\.shell 5\.06s \+ breakdown\.host 12\.09s \+ breakdown\.window 1\.92s/)
})
