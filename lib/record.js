/**
 * Boot-record assembly.
 *
 * One record answers "how long did this boot take, and who spent it" without
 * ever overstating its own certainty: every field that came from a snapshot
 * rather than an observed transition is marked, and the record's `precision`
 * is the worst of its rows.
 *
 * @module dsh-boot-meter/lib/record
 */

import { isoOf, roundMs } from './clock.js'
import { countRows, worstPrecision, rowTiming } from './rows.js'
import { topRows } from './summary.js'

/** Record shape version; bump when a field changes meaning. */
export const SCHEMA = 1

/**
 * Make a sortable, collision-resistant id for one boot.
 *
 * The timestamp prefix keeps file order and lexical order aligned, so the
 * newest record is also the last line of the JSONL file.
 *
 * @param {number} epochMilliseconds - wall clock at process start.
 * @param {string} profile - profile name.
 * @returns {string} e.g. `20261221T105318123Z-web-4f2a`.
 */
export function makeBootId(epochMilliseconds, profile) {
  const compact = new Date(epochMilliseconds).toISOString().replace(/[-:.]/g, '').replace('T', 'T').slice(0, 18)
  const suffix = Math.random().toString(16).slice(2, 6).padEnd(4, '0')
  return `${compact}Z-${profile}-${suffix}`
}

/**
 * Shape one row for storage: timings are derived once here, so the client and
 * the plugin-history route read the same numbers.
 *
 * @param {object} row - a finalized row.
 * @returns {object} the stored row.
 */
export function storedRow(row) {
  if (row.status === 'disabled') return { id: row.id, name: row.name, short: row.short, status: 'disabled' }
  const timing = rowTiming(row)
  /** @type {Record<string, unknown>} */
  const stored = {
    id: row.id,
    name: row.name,
    short: row.short,
    status: row.status,
    precision: row.precision,
  }
  if (row.inject !== undefined && row.inject.length > 0) stored.inject = row.inject
  if (typeof row.uid === 'number') stored.uid = row.uid
  if (timing.startAt !== null) stored.mountAt = roundMs(timing.startAt)
  if (timing.startRange !== null) stored.mountRange = timing.startRange.map(roundMs)
  if (timing.applyAt !== null) stored.applyStartAt = roundMs(timing.applyAt)
  if (timing.applyRange !== null) stored.applyStartRange = timing.applyRange.map(roundMs)
  if (timing.endAt !== null) stored.applyEndAt = roundMs(timing.endAt)
  if (timing.endRange !== null) stored.applyEndRange = timing.endRange.map(roundMs)
  if (timing.ownMs !== null) stored.ownMs = roundMs(timing.ownMs)
  if (timing.ownRange !== null) stored.ownRange = { min: roundMs(timing.ownRange.min), max: roundMs(timing.ownRange.max) }
  if (timing.waitMs !== null) stored.waitMs = roundMs(timing.waitMs)
  if (timing.waitRange !== null) stored.waitRange = { min: roundMs(timing.waitRange.min), max: roundMs(timing.waitRange.max) }
  if (timing.totalMs !== null) stored.totalMs = roundMs(timing.totalMs)
  if (row.error !== undefined) stored.error = row.error
  if (row.note !== undefined) stored.note = row.note
  return stored
}

/**
 * Assemble the complete boot record.
 *
 * @param {object} input - everything the collector gathered.
 * @param {string} input.bootId - id from {@link makeBootId}.
 * @param {object} input.clock - a `Clock`.
 * @param {object} input.env - `{ profile, platform, arch, node, electron, dsh }`.
 * @param {object} input.phases - `{ loaderStart, observedFrom, ready, interfaceReadyAt }`.
 * @param {readonly object[]} input.rows - finalized rows.
 * @param {{ chain: string[], estimated: boolean, reasons: string[] }} input.critical - critical-path result.
 * @param {number} input.overheadMs - this plugin's own cost on the startup path.
 * @param {number} input.finalizeMs - assembly cost, after readiness.
 * @param {string[]} input.warnings - config warnings and other notes.
 * @returns {object} the record.
 */
export function buildBootRecord(input) {
  const rows = input.rows.map(storedRow)
  const counts = countRows(rows)
  const precision = worstPrecision(rows)
  const totalMs = input.phases.ready === null ? null : roundMs(input.phases.ready)
  const blindWindowMs = input.phases.observedFrom === null || input.phases.loaderStart === null
    ? null
    : roundMs(input.phases.observedFrom - input.phases.loaderStart)
  const slowest = topRows(rows, { by: 'own', limit: 3 }).map(row => ({
    id: row.id,
    short: row.short,
    ownMs: row.ownMs,
    ownRange: row.ownRange,
    precision: row.precision,
    status: row.status,
  }))
  const notes = [...input.warnings]
  if (counts.estimated > 0) {
    notes.push(`${counts.estimated} row(s) had already settled before the observer mounted; their timings are ranges`)
  }
  if (input.critical.estimated) {
    notes.push('the critical chain includes an estimated row')
  }
  return {
    kind: 'boot',
    schema: SCHEMA,
    bootId: input.bootId,
    startedAt: isoOf(input.clock.timeOrigin),
    dsh: input.env.dsh ?? null,
    profile: input.env.profile ?? null,
    platform: input.env.platform,
    arch: input.env.arch,
    node: input.env.node,
    electron: input.env.electron ?? null,
    totalMs,
    phases: {
      shellPreHostMs: input.phases.shellPreHostMs === null || input.phases.shellPreHostMs === undefined
        ? null
        : roundMs(input.phases.shellPreHostMs),
      loaderStart: input.phases.loaderStart === null ? null : roundMs(input.phases.loaderStart),
      observedFrom: input.phases.observedFrom === null ? null : roundMs(input.phases.observedFrom),
      ready: totalMs,
      interfaceReadyAt: input.phases.interfaceReadyAt ?? null,
    },
    blindWindowMs,
    counts,
    precision,
    criticalPath: input.critical.chain,
    criticalEstimated: input.critical.estimated === true,
    slowest,
    overheadMs: roundMs(input.overheadMs),
    finalizeMs: roundMs(input.finalizeMs),
    rows,
    notes,
  }
}

/**
 * Join a later observation into an existing record without rewriting it.
 *
 * The client reports "the page is up" long after the launcher committed
 * readiness. Writing that as a patch line keeps the JSONL append-only: the
 * boot line is final the moment it is written.
 *
 * @param {object} record - a parsed boot record.
 * @param {object} patch - a parsed patch line.
 * @returns {object} the merged record.
 */
export function applyPatch(record, patch) {
  if (patch?.bootId !== record.bootId) return record
  const merged = { ...record }
  const phases = { ...(record.phases ?? {}) }
  let phasesChanged = false
  if (typeof patch.shellPreHostMs === 'number' && Number.isFinite(patch.shellPreHostMs) && patch.shellPreHostMs >= 0) {
    phases.shellPreHostMs = roundMs(patch.shellPreHostMs)
    phasesChanged = true
  }
  if (typeof patch.interfaceReadyAt === 'number' && Number.isFinite(patch.interfaceReadyAt) && phases.interfaceReadyAt == null) {
    phases.interfaceReadyAt = roundMs(patch.interfaceReadyAt)
    phasesChanged = true
  }
  if (phasesChanged) merged.phases = phases
  if (typeof patch.surface === 'string' && !merged.surface) merged.surface = patch.surface
  return merged
}