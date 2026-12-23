#!/usr/bin/env node
/**
 * Generate believable boot records for offline dashboard work.
 *
 * The dashboard is easiest to iterate on with data that contains the awkward
 * cases: concurrent rows, a plugin that fails, a plugin that quietly gets
 * slower over a week, and a handful of rows whose timing could only be
 * estimated. This script writes exactly that, in the same JSONL shape the Host
 * plugin produces.
 *
 * Usage:
 *   node scripts/mock-boots.mjs                 # writes ~/.dsh/state/boot-meter/boots-mock.jsonl
 *   node scripts/mock-boots.mjs ./out 12        # 12 boots into ./out
 *   node scripts/mock-boots.mjs ./out 12 desktop
 *
 * Then open the dashboard after pointing a profile at that directory, or copy
 * the file next to the real records: the reader only cares about the file name
 * `boots-<profile>.jsonl`.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const [, , targetArg, countArg, profileArg] = process.argv
const outDir = targetArg === undefined ? join(homedir(), '.dsh', 'state', 'boot-meter') : resolve(targetArg)
const bootCount = Math.max(1, Number(countArg ?? 9) || 9)
const profile = profileArg ?? 'mock'

/** Deterministic pseudo-random, so two runs produce the same picture. */
let seed = 20261221
const random = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return seed / 2147483648
}
const jitter = (base, spread) => base + (random() - 0.5) * spread

/**
 * A row in the shape the Host stores.
 * @param {object} input - row fields.
 * @returns {object} the stored row.
 */
function row(input) {
  const { id, name, status = 'ok', precision = 'exact', mount, start, end, inject = [], error } = input
  const round = value => Math.round(value * 10) / 10
  const stored = { id, name, short: name.split('/').pop(), status, precision }
  if (inject.length > 0) stored.inject = inject
  if (precision === 'exact') {
    stored.mountAt = round(mount)
    stored.applyStartAt = round(start)
    stored.applyEndAt = round(end)
    stored.ownMs = round(end - start)
    stored.waitMs = round(start - mount)
    stored.totalMs = round(end - mount)
  } else if (precision === 'partial') {
    stored.mountRange = [round(mount - 40), round(mount)]
    stored.applyStartAt = round(start)
    stored.applyEndAt = round(end)
    stored.ownMs = round(end - start)
    stored.waitRange = { min: 0, max: round(start - mount + 40) }
    stored.totalMs = round(end - (mount - 40))
  } else {
    stored.mountRange = [round(mount - 120), round(mount)]
    stored.applyStartRange = [round(start - 120), round(start)]
    stored.applyEndRange = [round(end - 120), round(end)]
    stored.ownRange = { min: 0, max: round(end - start + 120) }
    stored.waitRange = { min: 0, max: round(start - mount + 120) }
  }
  if (error !== undefined) stored.error = error
  return stored
}

/** The cast: stable rows plus one row that degrades across boots. */
const cast = [
  ['core', 'dsh-session-store', 0, []],
  ['core', 'dsh-session-log-deepseek', 0, []],
  ['core', 'dsh-typert-loader', 0, []],
  ['core', 'dsh-api-gateway', 0, ['typertRegistry']],
  ['core', 'dsh-workspace', 30, ['sessionProjections']],
  ['core', 'dsh-credentials-local', 0, []],
  ['core', 'dsh-web', 0, []],
  ['core', 'dsh-client-ui-layout', 0, []],
  ['core', 'dsh-client-ui-slots', 0, []],
  ['core', 'dsh-client-ui-renderer', 0, ['slots']],
  ['core', 'dsh-client-ui-sidebar', 0, ['slots', 'layout']],
  ['core', 'dsh-client-ui-chat', 0, ['slots', 'sessions']],
  ['extra', 'dsh-context', 400, ['sessionProjections']],
  ['extra', 'dsh-step-meter', 25, ['sessionProjections', 'tokenMeter']],
  ['extra', 'dsh-tool-isolation', 18, []],
  ['extra', 'dsh-pet', 40, []],
  ['extra', 'dsh-chat-import', 60, []],
  ['extra', 'dshmarket', 90, []],
  ['extra', 'dsh-whale-widget', 35, []],
  ['extra', 'dsh-timeline', 55, []],
  ['mcp', 'dsh-mcp-client', 0, []],
  ['mcp', 'dsh-rea-mcp', 120, ['mcpClient']],
]

/**
 * Build one boot.
 * @param {number} index - 0 is the oldest.
 * @returns {object} the record.
 */
function boot(index) {
  const age = bootCount - 1 - index
  // The villain: `dsh-context` creeps from ~400ms to ~1.8s across the series.
  const creep = 1 + age * 0.06 + (bootCount - 1 - age) * 0.02
  const ready = jitter(2600, 240) + age * 40
  const rows = []
  let clock = 300
  for (const [group, name, base, inject] of cast) {
    const mount = jitter(clock, 60)
    const wait = Math.min(base, jitter(40, 60))
    const slow = name === 'dsh-context'
    const own = slow ? jitter(1400 * creep, 120) : jitter(base === 0 ? 6 : base, 18)
    const start = mount + wait
    const end = start + own
    const id = `include:${name.replace(/^dsh-/, '')}`
    if (name === 'dsh-pet' && index === bootCount - 2) {
      rows.push(row({ id, name, status: 'failed', precision: 'exact', mount, start, end: start + 2, inject, error: 'Error: cannot find module `meow`' }))
      continue
    }
    if (name === 'dsh-chat-import' && index === 1) {
      rows.push(row({ id, name, status: 'inactive', precision: 'partial', mount, start: end + 200, end: end + 200, inject }))
      continue
    }
    rows.push(row({ id, name, precision: index < 2 && name.startsWith('dsh-client-ui') ? 'estimated' : index === 3 && name === 'dshmarket' ? 'partial' : 'exact', mount, start, end, inject }))
    clock += jitter(6, 4)
  }
  for (const id of ['dsh-experimental-foo', 'dsh-experimental-bar']) {
    rows.push({ id: `include:${id}`, name: id, short: id, status: 'disabled' })
  }
  const totalMs = Math.max(ready, Math.max(...rows.map(entry => entry.applyEndAt ?? entry.applyEndRange?.[1] ?? 0)))
  const ok = rows.filter(entry => entry.status === 'ok').length
  const failed = rows.filter(entry => entry.status === 'failed').length
  const inactive = rows.filter(entry => entry.status === 'inactive').length
  const disabled = rows.filter(entry => entry.status === 'disabled').length
  const counts = {
    total: rows.length,
    ok,
    failed,
    inactive,
    disabled,
    exact: rows.filter(entry => entry.precision === 'exact').length,
    partial: rows.filter(entry => entry.precision === 'partial').length,
    estimated: rows.filter(entry => entry.precision === 'estimated').length,
  }
  const criticalPath = ['include:mcp-client', 'include:rea-mcp']
  const start = Date.UTC(2026, 11, 15, 9, 0, 0) + index * 26 * 60 * 60 * 1000
  return {
    kind: 'boot',
    schema: 1,
    bootId: `mock-${String(index + 1).padStart(2, '0')}`,
    startedAt: new Date(start).toISOString(),
    dsh: '0.3.0-rc.4',
    profile,
    platform: 'win32',
    arch: 'x64',
    node: '24.22.3',
    electron: profile === 'desktop' ? '44.11.5' : null,
    totalMs: Math.round(totalMs * 10) / 10,
    phases: {
      shellPreHostMs: profile === 'desktop' ? Math.round(jitter(4900, 600) * 10) / 10 : null,
      loaderStart: Math.round(jitter(500, 40) * 10) / 10,
      observedFrom: Math.round(jitter(3100, 120) * 10) / 10,
      ready: Math.round(totalMs * 10) / 10,
      interfaceReadyAt: index >= bootCount - 4 ? Math.round((totalMs + jitter(1900, 700)) * 10) / 10 : null,
    },
    blindWindowMs: Math.round(jitter(2600, 120) * 10) / 10,
    counts,
    precision: counts.estimated > 0 ? 'estimated' : counts.partial > 0 ? 'partial' : 'exact',
    criticalPath,
    criticalEstimated: false,
    slowest: rows
      .filter(entry => entry.status !== 'disabled')
      .map(entry => ({ id: entry.id, short: entry.short, ownMs: entry.ownMs ?? null, ownRange: entry.ownRange ?? null, precision: entry.precision, status: entry.status }))
      .sort((left, right) => (right.ownMs ?? right.ownRange?.max ?? 0) - (left.ownMs ?? left.ownRange?.max ?? 0))
      .slice(0, 3),
    overheadMs: Math.round(jitter(4.2, 1.6) * 10) / 10,
    finalizeMs: Math.round(jitter(2.5, 1) * 10) / 10,
    rows,
    notes: counts.estimated > 0 ? [`${counts.estimated} row(s) had already settled before the observer mounted; their timings are ranges`] : [],
  }
}

await mkdir(outDir, { recursive: true })
const path = join(outDir, `boots-${profile}.jsonl`)
const body = Array.from({ length: bootCount }, (_, index) => JSON.stringify(boot(index))).join('\n')
await writeFile(path, `${body}\n`, 'utf8')
console.log(`${path}`)
console.log(`${bootCount} boots · ${body.split('\n').length - 1} records · profile "${profile}"`)