/**
 * Pure helpers for the dashboard: formatting, scales, tick selection, value
 * extraction from a stored row, and the Markdown report.
 *
 * Nothing here touches the DOM or React, so the waterfall's geometry can be
 * reasoned about — and reviewed — without rendering a page.
 */

/** One row of a stored boot record. */
export interface RowLike {
  id: string
  name: string
  short: string
  status: 'ok' | 'failed' | 'inactive' | 'disabled' | string
  precision: 'exact' | 'partial' | 'estimated' | string
  inject?: string[]
  mountAt?: number
  mountRange?: [number, number]
  applyStartAt?: number
  applyStartRange?: [number, number]
  applyEndAt?: number
  applyEndRange?: [number, number]
  ownMs?: number
  ownRange?: { min: number; max: number }
  waitMs?: number
  waitRange?: { min: number; max: number }
  totalMs?: number
  error?: string
  uid?: number
}

/** The compact list entry for one boot. */
export interface BootSummary {
  bootId: string
  startedAt: string
  dsh: string | null
  profile: string | null
  platform: string
  node: string
  electron: string | null
  totalMs: number | null
  phases: {
    shellPreHostMs?: number | null
    loaderStart: number | null
    observedFrom: number | null
    ready: number | null
    interfaceReadyAt: number | null
  }
  counts: Record<string, number>
  precision: string
  overheadMs: number
  finalizeMs: number
  blindWindowMs: number | null
  criticalPath: string[]
  criticalEstimated: boolean
  slowest: { id: string; short: string; ownMs: number | null; ownRange: { min: number; max: number } | null; precision: string; status: string }[]
  notes: string[]
}

/** One full boot record. */
export interface BootRecord extends BootSummary {
  kind: 'boot'
  schema: number
  arch: string
  rows: RowLike[]
  surface?: string
}

/** `/list` answer. */
export interface ListAnswer {
  boots: BootSummary[]
  config: { keep: number; slowThresholdMs: number; regressionRatio: number }
  latest: string | null
  current: string
}

/** `/plugin` answer. */
export interface PluginAnswer {
  id: string
  name: string | null
  points: { bootId: string; startedAt: string; readyMs: number | null; status: string; precision: string; ownMs: number | null; ownRange: { min: number; max: number } | null; totalMs: number | null; error: string | null }[]
  stats: { count: number; min: number; max: number; mean: number; median: number; p90: number } | null
  regression: { value: number; baseline: number; ratio: number; deltaMs: number; verdict: string } | null
  slowThresholdMs: number
}

/** Longest delay still worth calling "window ready"; a visit much later is not part of startup. */
export const INTERFACE_WINDOW_MS = 60_000

/** Round a finite duration to 0.1 ms. */
function roundTenth(ms: number): number {
  return Math.round(Math.max(0, ms) * 10) / 10
}

/** Time spent by the desktop shell before spawning the Host process, or `null`. */
export function shellPreHostMs(record: Pick<BootSummary, 'phases'>): number | null {
  const value = record.phases?.shellPreHostMs
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? roundTenth(value) : null
}

/** Time from Host start until the window first became visible, capped to the startup window. */
export function windowReadyMs(record: Pick<BootSummary, 'phases'>): number | null {
  const value = record.phases?.interfaceReadyAt
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= INTERFACE_WINDOW_MS
    ? roundTenth(value)
    : null
}

/** Time between Host `appReady` and the window first becoming visible, or `null`. */
export function postReadyMs(record: Pick<BootSummary, 'phases' | 'totalMs'>): number | null {
  const host = record.phases?.ready ?? record.totalMs
  const win = windowReadyMs(record)
  if (typeof host !== 'number' || !Number.isFinite(host) || win === null) return null
  return roundTenth(win - host)
}

/** Full perceived boot duration (shell + Host + window paint), or `null` when only Host timing exists. */
export function perceivedTotalMs(record: Pick<BootSummary, 'phases' | 'totalMs'>): number | null {
  const host = record.phases?.ready ?? record.totalMs
  if (typeof host !== 'number' || !Number.isFinite(host) || host < 0) return null
  const shell = shellPreHostMs(record)
  const post = postReadyMs(record)
  if (shell === null && post === null) return null
  return roundTenth((shell ?? 0) + host + (post ?? 0))
}

/** Three-segment breakdown of a boot record. */
export interface BootBreakdown {
  shellMs: number | null
  hostMs: number | null
  windowMs: number | null
  perceivedMs: number | null
}

/** Extract the shell / Host / window breakdown for display. */
export function bootBreakdown(record: Pick<BootSummary, 'phases' | 'totalMs'>): BootBreakdown {
  const rawHost = record.phases?.ready ?? record.totalMs
  const hostMs = typeof rawHost === 'number' && Number.isFinite(rawHost) && rawHost >= 0 ? roundTenth(rawHost) : null
  const shellMs = shellPreHostMs(record)
  const windowMs = postReadyMs(record)
  const perceivedMs = perceivedTotalMs(record)
  return { shellMs, hostMs, windowMs, perceivedMs }
}

/** Seconds below one minute, then `m:ss`, for a boot total. */
export function formatDuration(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(Math.round(ms / 10) / 100).toFixed(2)}s`
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1000)
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`
}

/** A millisecond figure with tabular-friendly rounding. */
export function formatMs(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
  return ms >= 100 ? `${Math.round(ms)}` : `${Math.round(ms * 10) / 10}`
}

/** A signed delta, e.g. `+812ms` / `-1.20s`. */
export function formatDelta(ms: number): string {
  const sign = ms >= 0 ? '+' : '-'
  return `${sign}${formatDuration(Math.abs(ms))}`
}

/** Median of the finite values, or `null`. */
export function median(values: readonly (number | null | undefined)[]): number | null {
  const sorted = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b)
  if (sorted.length === 0) return null
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/** Positions for axis labels: 1/2/5×10ⁿ steps under `max`. */
export function niceTicks(max: number, target = 5): number[] {
  if (!Number.isFinite(max) || max <= 0) return [0]
  const raw = max / Math.max(1, target)
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  const normalized = raw / magnitude
  const step = (normalized >= 5 ? 10 : normalized >= 2 ? 5 : normalized >= 1 ? 2 : 1) * magnitude
  const ticks: number[] = []
  for (let value = 0; value <= max + step * 0.001; value += step) ticks.push(Math.round(value * 100) / 100)
  return ticks
}

/** How the waterfall maps time to pixels. `sqrt` only compresses the view. */
export type ScaleMode = 'linear' | 'sqrt'

/** Which plugin family a row belongs to. */
export type RowScope = 'all' | 'official' | 'third'

/** How the waterfall orders its rows. */
export type RowSort = 'boot' | 'own' | 'total' | 'wait' | 'name'

/**
 * Classify one row by the package specifier it was loaded from.
 *
 * DSH's shipped bundles live under `@deepseek-ai/`; cordis' own framework rows
 * (`cordis:include`, `cordis:group`, `cordis`) carry no package scope but come
 * with the Harness just the same, so both are official. Everything else — a
 * local path, a registry name, an experimental checkout — is third-party. The
 * label describes where the row came from, not who wrote it.
 */
export function scopeOf(row: RowLike): 'official' | 'third' {
  const name = row.name ?? ''
  return name.startsWith('@deepseek-ai/') || name === 'cordis' || name.startsWith('cordis:') ? 'official' : 'third'
}

/** Whether a row belongs to the selected scope. */
export function inScope(row: RowLike, scope: RowScope): boolean {
  return scope === 'all' || scopeOf(row) === scope
}

/**
 * A normalized position function (`0..1`) for one axis.
 * Sqrt mode keeps a 4.5s row dominant while still giving 5ms rows a visible bar;
 * the labels always show the real milliseconds.
 */
export function scaleOf(mode: ScaleMode, max: number): (value: number) => number {
  if (!Number.isFinite(max) || max <= 0) return () => 0
  if (mode === 'sqrt') return value => Math.sqrt(Math.max(0, Math.min(value, max)) / max)
  return value => Math.max(0, Math.min(value, max)) / max
}

/** First time the row existed (fiber created). */
export function rowMount(row: RowLike): number {
  return row.mountAt ?? row.mountRange?.[0] ?? 0
}

/**
 * The row's best-known mount interval. Estimated rows keep both ends: the bar
 * must show a window, not a fake point.
 */
export function rowMountWindow(row: RowLike): [number, number] {
  if (typeof row.mountAt === 'number') return [row.mountAt, row.mountAt]
  if (row.mountRange !== undefined) return row.mountRange
  return [0, 0]
}

/** When the row stopped waiting (upper bound when ranged). */
export function rowApplyStart(row: RowLike): number | null {
  if (typeof row.applyStartAt === 'number') return row.applyStartAt
  if (row.applyStartRange !== undefined) return row.applyStartRange[1]
  return null
}

/** When the row settled (upper bound when ranged). */
export function rowEnd(row: RowLike): number | null {
  if (typeof row.applyEndAt === 'number') return row.applyEndAt
  if (row.applyEndRange !== undefined) return row.applyEndRange[1]
  return null
}

/** A row's own cost for ranking, using the upper bound when only a range exists. */
export function rowOwn(row: RowLike): number {
  if (typeof row.ownMs === 'number') return row.ownMs
  if (row.ownRange !== undefined) return row.ownRange.max
  return 0
}

/** A row's total cost (mount → settled), using bounds when needed. */
export function rowTotal(row: RowLike): number {
  if (typeof row.totalMs === 'number') return row.totalMs
  const end = rowEnd(row)
  return end === null ? 0 : Math.max(0, end - rowMountWindow(row)[0])
}

/** The row's waiting cost, for the tooltip. */
export function rowWait(row: RowLike): number | null {
  if (typeof row.waitMs === 'number') return row.waitMs
  if (row.waitRange !== undefined) return row.waitRange.max
  return null
}

/** `HH:MM:SS` in the browser's timezone. */
export function clockOf(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleTimeString(undefined, { hour12: false })
}

/** `MM-DD HH:MM` for a boot select option. */
export function stampOf(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${month}-${day} ${hours}:${minutes}`
}

/** Compare a total against a baseline median; mirrors the Host's verdict language. */
export function compare(total: number | null, baseline: number | null, ratio: number): { verdict: string; factor: number; deltaMs: number } | null {
  if (typeof total !== 'number' || typeof baseline !== 'number' || baseline <= 0) return null
  const factor = total / baseline
  const deltaMs = total - baseline
  const verdict = factor > Math.max(1.05, ratio) ? 'regression' : factor > 1.05 ? 'slower' : factor < 0.95 ? 'faster' : 'same'
  return { verdict, factor, deltaMs }
}

/**
 * Split the rows into the waterfall's drawable bars.
 * Rows without a usable end are dropped: they have nothing to measure.
 */
export function waterfallRows(rows: readonly RowLike[], options: { scope?: RowScope; sort?: RowSort } = {}): RowLike[] {
  const { scope = 'all', sort = 'boot' } = options
  const visible = rows.filter(row => row.status !== 'disabled' && rowEnd(row) !== null && inScope(row, scope))
  return sortRows(visible, sort)
}

/**
 * Order the visible rows for the waterfall.
 *
 * `boot` keeps the timeline order (mount time, then the heavier row first when
 * two rows mounted together) so the chart still reads top-to-bottom as the boot
 * happened. The other orders answer "what cost the most" without moving the
 * bars: every bar keeps its real time position on the axis.
 */
export function sortRows(rows: readonly RowLike[], sort: RowSort): RowLike[] {
  const sorted = rows.slice()
  switch (sort) {
    case 'own':
      return sorted.sort((left, right) => rowOwn(right) - rowOwn(left) || rowMount(left) - rowMount(right))
    case 'total':
      return sorted.sort((left, right) => rowTotal(right) - rowTotal(left) || rowOwn(right) - rowOwn(left))
    case 'wait':
      return sorted.sort((left, right) => (rowWait(right) ?? -1) - (rowWait(left) ?? -1) || rowOwn(right) - rowOwn(left))
    case 'name':
      return sorted.sort((left, right) => left.short.localeCompare(right.short) || rowMount(left) - rowMount(right))
    default:
      return sorted.sort((left, right) => {
        const byMount = rowMount(left) - rowMount(right)
        if (Math.abs(byMount) > 0.5) return byMount
        return rowOwn(right) - rowOwn(left)
      })
  }
}

/** Top rows by mean own cost across the loaded boots, for the stacked trend. */
export function trendSeries(boots: readonly BootRecord[], limit = 5): { id: string; short: string; values: number[] }[] {
  const order = boots.slice().reverse() // oldest first
  const totals = new Map<string, { short: string; values: number[] }>()
  for (const record of order) {
    for (const row of record.rows ?? []) {
      if (row.status === 'disabled') continue
      const entry = totals.get(row.id) ?? { short: row.short, values: new Array(order.length).fill(0) }
      entry.values[order.indexOf(record)] = rowOwn(row)
      totals.set(row.id, entry)
    }
  }
  return [...totals.entries()]
    .map(([id, entry]) => ({ id, short: entry.short, values: entry.values }))
    .sort((left, right) => sum(right.values) - sum(left.values))
    .slice(0, limit)
}

/** Sum helper that ignores holes in a series. */
function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + (Number.isFinite(value) ? value : 0), 0)
}

/** Build the copyable Markdown report for one boot. */
export function markdownReport(record: BootRecord, t: (key: string, params?: Record<string, string | number>) => string, threshold: number): string {
  const slow = [...(record.rows ?? [])]
    .filter(row => row.status !== 'disabled')
    .sort((left, right) => rowOwn(right) - rowOwn(left))
    .slice(0, 10)
  const breakdown = bootBreakdown(record)
  const perceivedLine = breakdown.perceivedMs === null
    ? []
    : [
      `- ${t('kpi.perceived')}: **${formatDuration(breakdown.perceivedMs)}** (`
      + [
        breakdown.shellMs !== null ? `${t('breakdown.shell')} ${formatDuration(breakdown.shellMs)}` : null,
        breakdown.hostMs !== null ? `${t('breakdown.host')} ${formatDuration(breakdown.hostMs)}` : null,
        breakdown.windowMs !== null ? `${t('breakdown.window')} ${formatDuration(breakdown.windowMs)}` : null,
      ].filter(Boolean).join(' + ')
      + ')',
    ]
  const lines = [
    `## ${t('page.title')} — ${stampOf(record.startedAt)} (${record.profile ?? '?'}, DSH ${record.dsh ?? '?'})`,
    '',
    ...perceivedLine,
    `- ${t('kpi.total')}: **${formatDuration(record.totalMs)}**`,
    `- ${t('kpi.rows')}: ${record.counts?.ok ?? 0}/${record.counts?.total ?? 0} (${record.counts?.failed ?? 0} failed)`,
    `- ${t('precision.exact')}/${t('precision.partial')}/${t('precision.estimated')}: ${record.counts?.exact ?? 0} / ${record.counts?.partial ?? 0} / ${record.counts?.estimated ?? 0}`,
    `- ${t('kpi.overhead')}: ${formatMs(record.overheadMs)}ms`,
    '',
    `| # | row | own | total | ${t('waterfall.wait')} |`,
    '|---|---|---|---|---|',
    ...slow.map((row, index) => `| ${index + 1} | \`${row.id}\` | ${formatMs(rowOwn(row))}ms${rowOwn(row) > threshold ? ' ⚠' : ''} | ${formatMs(rowTotal(row))}ms | ${formatMs(rowWait(row))}ms |`),
    '',
    `_${t('critical.title')}: ${record.criticalPath?.join(' → ') || '—'}_`,
  ]
  return lines.join('\n')
}
