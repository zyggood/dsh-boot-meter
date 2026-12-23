/**
 * The dashboard's charts, hand-written with SVG.
 *
 * Three ideas keep them readable at real sizes:
 * - the waterfall splits every row into *waiting* and *own work*, and hatches
 *   anything that is a bound rather than a measurement;
 * - a square-root view compresses the 4-second outlier so 5 ms rows remain
 *   visible, while every printed number stays a real millisecond value;
 * - the trend stacks only the heaviest rows, so "which plugin made it slower"
 *   is a visible step change rather than a colour soup.
 */
import { useEffect, useMemo, useRef, useState } from 'react'

import type { BootRecord, BootSummary, RowLike, ScaleMode } from './model'
import {
  bootBreakdown,
  compare,
  formatDuration,
  formatMs,
  inScope,
  median,
  niceTicks,
  perceivedTotalMs,
  rowApplyStart,
  rowEnd,
  rowMount,
  rowMountWindow,
  rowOwn,
  rowTotal,
  rowWait,
  scaleOf,
  trendSeries,
  waterfallRows,
  type RowScope,
  type RowSort,
} from './model'

/** Translate function shape shared by every component. */
export type TFn = (key: string, params?: Record<string, string | number>) => string

/** Row height in the waterfall, shared by the label column and the SVG. */
const ROW_H = 20
const AXIS_H = 22

/**
 * Observe a box's width so the SVG can use pixel coordinates.
 * @param ref - the element to measure.
 * @returns its content width in pixels.
 */
function useWidth(ref: { current: HTMLElement | null }): number {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const node = ref.current
    if (node === null) return
    const read = (): void => setWidth(Math.max(0, node.getBoundingClientRect().width))
    read()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(read)
    observer.observe(node)
    return () => observer.disconnect()
  }, [ref])
  return width
}

/** A colour for the i-th stacked series, derived from the theme's data accent. */
function areaFill(index: number): string {
  const opacities = [42, 30, 22, 16, 11]
  const opacity = opacities[Math.min(index, opacities.length - 1)]
  return `color-mix(in srgb, var(--dsw-alias-state-business-primary, #4C7DFF) ${opacity}%, transparent)`
}

/** Legend swatch for the same series. */
function areaColor(index: number): string {
  const opacities = [62, 45, 34, 25, 18]
  return `color-mix(in srgb, var(--dsw-alias-state-business-primary, #4C7DFF) ${opacities[Math.min(index, opacities.length - 1)]}%, transparent)`
}

/** The accent used for measured work: DSH's business state colour. */
const WORK = 'var(--dsw-alias-state-business-primary, #4C7DFF)'
const WORK_SOFT = 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #4C7DFF) 24%, transparent)'

/**
 * The KPI row: perceived (or host) total against the recent median, slowest row, counts, own cost.
 */
export function Kpis(props: {
  record: BootRecord
  history: readonly BootSummary[]
  t: TFn
  ratio: number
  formatDelta: (ms: number) => string
}): JSX.Element {
  const { record, history, t, ratio, formatDelta } = props
  const breakdown = bootBreakdown(record)
  const usePerceived = breakdown.perceivedMs !== null
  const currentTotal = usePerceived ? breakdown.perceivedMs : record.totalMs
  const priorTotals = history
    .filter(entry => entry.bootId !== record.bootId)
    .slice(0, 10)
    .map(entry => (usePerceived ? perceivedTotalMs(entry) : entry.totalMs))
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  const baseline = median(priorTotals)
  const delta = compare(currentTotal, baseline, ratio)
  const arrow = delta === null ? null : delta.deltaMs > 0 ? 'up' : delta.deltaMs < 0 ? 'down' : 'flat'
  const slowest = record.slowest?.[0]
  const counts = record.counts ?? {}

  return (
    <div className="bm-kpis">
      <div className="bm-kpi">
        <div className="bm-kpi-label">{t(usePerceived ? 'kpi.perceived' : 'kpi.total')}</div>
        <div className="bm-kpi-value bm-mono">
          {formatDuration(currentTotal)}
          {arrow !== null && delta !== null
            ? <span className={`bm-delta ${arrow}`} title={t(`delta.${delta.verdict}`)}>{arrow === 'up' ? '↑' : arrow === 'down' ? '↓' : '↔'} {formatDelta(delta.deltaMs)}</span>
            : null}
        </div>
        <div className="bm-kpi-hint">
          {delta !== null
            ? t('kpi.compared', { count: priorTotals.length })
            : t(usePerceived ? 'kpi.perceivedHint' : 'kpi.totalHint')}
        </div>
      </div>
      <div className="bm-kpi">
        <div className="bm-kpi-label">{t('kpi.slowest')}</div>
        <div className="bm-kpi-value bm-mono" title={slowest?.id ?? ''}>
          {slowest === undefined
            ? '—'
            : <> {formatDuration(slowest.ownMs ?? slowest.ownRange?.max)}</>}
        </div>
        <div className="bm-kpi-hint">{slowest?.short ?? t('kpi.slowestHint')}</div>
      </div>
      <div className="bm-kpi">
        <div className="bm-kpi-label">{t('kpi.rows')}</div>
        <div className="bm-kpi-value bm-mono">
          {counts.ok ?? 0}
          <small>/ {counts.total ?? 0}</small>
        </div>
        <div className="bm-kpi-hint">
          {t('kpi.rowsHint', {
            ok: counts.ok ?? 0,
            failed: counts.failed ?? 0,
            inactive: counts.inactive ?? 0,
            disabled: counts.disabled ?? 0,
          })}
        </div>
      </div>
      <div className="bm-kpi">
        <div className="bm-kpi-label">{t('kpi.overhead')}</div>
        <div className="bm-kpi-value bm-mono">
          {formatMs(record.overheadMs)}
          <small>ms</small>
        </div>
        <div className="bm-kpi-hint" title={t('kpi.overheadHint')}>
          {usePerceived && breakdown.hostMs !== null
            ? t('kpi.hostTotal', { time: formatDuration(breakdown.hostMs) })
            : t('kpi.overheadHint')}
        </div>
      </div>
    </div>
  )
}

/**
 * Three-segment bar splitting perceived boot into desktop shell, Host plugins, and window paint.
 */
export function EndToEndBreakdown(props: { record: BootRecord; t: TFn }): JSX.Element | null {
  const { record, t } = props
  const { shellMs, hostMs, windowMs, perceivedMs } = bootBreakdown(record)
  if (perceivedMs === null || hostMs === null || perceivedMs <= 0) return null

  const segments: { key: 'shell' | 'host' | 'window'; label: string; ms: number }[] = []
  if (shellMs !== null && shellMs > 0) {
    segments.push({ key: 'shell', label: t('breakdown.shell'), ms: shellMs })
  }
  segments.push({ key: 'host', label: t('breakdown.host'), ms: hostMs })
  if (windowMs !== null && windowMs > 0) {
    segments.push({ key: 'window', label: t('breakdown.window'), ms: windowMs })
  }

  return (
    <div className="bm-card">
      <div className="bm-card-head">
        <div className="bm-card-title">{t('breakdown.title')}</div>
        <div className="bm-card-hint">{t('breakdown.hint')}</div>
        <div className="bm-card-tools bm-mono" style={{ fontSize: 12.5, fontWeight: 600 }}>
          {formatDuration(perceivedMs)}
        </div>
      </div>
      <div className="bm-e2e">
        <div className="bm-e2e-bar" role="img" aria-label={t('breakdown.title')}>
          {segments.map(seg => (
            <div
              key={seg.key}
              className={`bm-e2e-seg ${seg.key}`}
              style={{ flexGrow: seg.ms, flexBasis: 0 }}
              title={`${seg.label}: ${formatDuration(seg.ms)} (${Math.round((seg.ms / perceivedMs) * 100)}%)`}
            />
          ))}
        </div>
        <div className="bm-e2e-legend">
          {segments.map(seg => (
            <span key={seg.key} className="bm-e2e-item bm-mono">
              <i className={seg.key} />
              <span>{seg.label}</span>
              <b>{formatDuration(seg.ms)}</b>
              <small>{Math.round((seg.ms / perceivedMs) * 100)}%</small>
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

/** One bar segment inside the waterfall. */
interface Segment {
  from: number
  to: number
  kind: 'wait' | 'own'
  exact: boolean
}

/**
 * Split one row into drawable segments, honouring bounds.
 * @param row - the stored row.
 * @returns its segments; an already-settled row yields a single window.
 */
function segmentsOf(row: RowLike): Segment[] {
  const end = rowEnd(row)
  if (end === null) return []
  if (row.precision === 'estimated') {
    const window = rowMountWindow(row)
    const endWindow = row.applyEndRange ?? [window[1], end]
    return [{ from: window[0], to: Math.max(endWindow[1], end), kind: 'own', exact: false }]
  }
  const mountWindow = rowMountWindow(row)
  const applyAt = rowApplyStart(row)
  const from = mountWindow[1]
  const segments: Segment[] = []
  if (applyAt !== null && applyAt > from) {
    segments.push({ from, to: applyAt, kind: 'wait', exact: row.mountAt !== undefined })
  }
  const ownFrom = applyAt ?? from
  segments.push({ from: ownFrom, to: end, kind: 'own', exact: row.applyStartAt !== undefined && row.applyEndAt !== undefined })
  return segments
}

/**
 * The boot waterfall.
 */
export function Waterfall(props: {
  record: BootRecord
  t: TFn
  threshold: number
  critical: Set<string>
  selectedId: string | null
  scope: RowScope
  sort: RowSort
  onScope: (scope: RowScope) => void
  onSort: (sort: RowSort) => void
  onSelect: (row: RowLike) => void
}): JSX.Element {
  const { record, t, threshold, critical, selectedId, scope, sort, onScope, onSort, onSelect } = props
  const [mode, setMode] = useState<ScaleMode>('linear')
  const [hover, setHover] = useState<{ row: RowLike; left: number; top: number } | null>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const width = useWidth(trackRef)
  const rows = useMemo(() => waterfallRows(record.rows, { scope, sort }), [record, scope, sort])
  useEffect(() => {
    setHover(null)
  }, [record, scope, sort])
  const max = Math.max(1, record.totalMs ?? 0)
  const pos = scaleOf(mode, max)
  const ticks = niceTicks(max, 5)
  const height = rows.length * ROW_H

  const x = (value: number): number => pos(value) * Math.max(0, width)

  /** Place the floating tooltip beside the pointer, in page-relative pixels. */
  const placeTip = (clientX: number, clientY: number, row: RowLike): void => {
    const box = rootRef.current?.getBoundingClientRect()
    if (box === undefined) return
    const maxLeft = Math.max(4, (rootRef.current?.clientWidth ?? 0) - 296)
    setHover({
      row,
      left: Math.max(4, Math.min(clientX - box.left + 12, maxLeft)),
      top: Math.max(4, clientY - box.top + 14),
    })
  }

  return (
    <div className="bm-wf" ref={rootRef}>
      <div className="bm-card-head">
        <div className="bm-card-title">{t('waterfall.title')}</div>
        <div className="bm-card-hint">{t('waterfall.hint')}</div>
        <div className="bm-card-tools">
          <div className="bm-seg" role="group" aria-label={t('filter.label')}>
            {(['all', 'official', 'third'] as const).map(value => (
              <button key={value} type="button" aria-pressed={scope === value} onClick={() => onScope(value)}>
                {t(`filter.${value}`)}
              </button>
            ))}
          </div>
          <select
            className="bm-select"
            value={sort}
            onChange={event => onSort(event.target.value as RowSort)}
            aria-label={t('sort.label')}
            title={t('sort.label')}
          >
            {(['boot', 'own', 'total', 'wait', 'name'] as const).map(value => (
              <option key={value} value={value}>{t(`sort.${value}`)}</option>
            ))}
          </select>
          <div className="bm-legend">
            <span className="bm-chip wait">{t('waterfall.wait')}</span>
            <span className="bm-chip">{t('waterfall.own')}</span>
            <span className="bm-chip critical">{t('waterfall.critical')}</span>
            <span className="bm-chip estimated">{t('waterfall.estimated')}</span>
          </div>
          <div className="bm-seg" role="group" aria-label={t('waterfall.legend')}>
            <button type="button" aria-pressed={mode === 'linear'} onClick={() => setMode('linear')}>{t('waterfall.scaleLinear')}</button>
            <button type="button" aria-pressed={mode === 'sqrt'} onClick={() => setMode('sqrt')}>{t('waterfall.scaleSqrt')}</button>
          </div>
        </div>
      </div>
          <div className="bm-wf-scroll">
            {rows.length === 0 && <div className="bm-card-hint" style={{ padding: '2px 14px 12px' }}>{t('filter.empty')}</div>}
            <div className="bm-wf-grid" style={rows.length === 0 ? { display: 'none' } : undefined}>
              <div className="bm-wf-labels">
                <div style={{ height: AXIS_H }} />
                {rows.map(row => (
                  <div
                    key={row.id}
                    className={`bm-wf-label${critical.has(row.id) ? ' critical' : ''}${row.precision === 'estimated' ? ' estimated' : ''}${selectedId === row.id ? ' active' : ''}`}
                    title={row.name}
                    role="button"
                    tabIndex={0}
                    onClick={() => onSelect(row)}
                    onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(row) } }}
                  >
                    <i className="bm-wf-dot" />
                    <span>{row.short}</span>
                  </div>
                ))}
              </div>
              <div className="bm-wf-track" ref={trackRef}>
                <svg width={Math.max(1, width)} height={AXIS_H + Math.max(ROW_H, height)} role="img" aria-label={t('waterfall.title')}>
                  <g>
                    {ticks.map(tick => (
                      <g key={tick}>
                        <line className={tick === 0 ? 'bm-wf-tick' : 'bm-wf-gridline'} x1={x(tick)} x2={x(tick)} y1={AXIS_H - 4} y2={AXIS_H + height} />
                        <text className="bm-wf-mark" x={x(tick)} y={AXIS_H - 8} textAnchor={tick === 0 ? 'start' : 'middle'}>{formatMs(tick)}</text>
                      </g>
                    ))}
                    {record.phases?.loaderStart !== null && record.phases?.loaderStart !== undefined && (
                      <g>
                        <line className="bm-wf-now" x1={x(record.phases.loaderStart)} x2={x(record.phases.loaderStart)} y1={AXIS_H - 4} y2={AXIS_H + height} />
                        <text className="bm-wf-mark" x={x(record.phases.loaderStart) + 4} y={AXIS_H + 8}>{t('waterfall.loaderStart')}</text>
                      </g>
                    )}
                  </g>
                  {rows.map((row, index) => {
                    const y = AXIS_H + index * ROW_H
                    const segments = segmentsOf(row)
                    const isCritical = critical.has(row.id)
                    return (
                      <g key={row.id} className={`bm-wf-row${selectedId === row.id ? ' active' : ''}`}>
                        {row.precision === 'estimated' && (
                          <rect
                            className="bm-wf-bar"
                            x={x(rowMountWindow(row)[0])}
                            y={y + ROW_H / 2 - 3}
                            width={Math.max(2, x(rowEnd(row) ?? 0) - x(rowMountWindow(row)[0]))}
                            height={6}
                            rx={3}
                            fill="url(#bm-hatch)"
                            stroke="var(--dsw-alias-label-tertiary, #8a8a8e)"
                            strokeWidth={0.8}
                            strokeDasharray="3 2"
                          />
                        )}
                        {row.precision !== 'estimated' && segments.map((segment, segmentIndex) => {
                          const from = x(segment.from)
                          const to = x(segment.to)
                          const barWidth = Math.max(segment.kind === 'own' ? 1.6 : 0.8, to - from)
                          const slow = segment.kind === 'own' && rowOwn(row) > threshold
                          const fill = segment.kind === 'wait'
                            ? WORK_SOFT
                            : slow
                              ? 'var(--dsw-alias-state-error-primary, #d92d20)'
                              : isCritical
                                ? WORK
                                : 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #4C7DFF) 82%, transparent)'
                          return (
                            <rect
                              key={segmentIndex}
                              className="bm-wf-bar"
                              x={from}
                              y={y + 5}
                              width={barWidth}
                              height={ROW_H - 10}
                              rx={4}
                              fill={segment.exact ? fill : 'url(#bm-hatch)'}
                              opacity={segment.exact ? (segment.kind === 'wait' ? 1 : isCritical ? 1 : 0.78) : 0.85}
                              stroke={segment.exact ? 'none' : 'var(--dsw-alias-label-tertiary, #8a8a8e)'}
                              strokeWidth={segment.exact ? 0 : 0.8}
                              strokeDasharray={segment.exact ? undefined : '3 2'}
                            />
                          )
                        })}
                        {/* The hit rect stays on top: a row's bar is a picture, not a control. */}
                        <rect
                          className="bm-wf-hit"
                          x={0}
                          y={y}
                          width={Math.max(1, width)}
                          height={ROW_H}
                          onClick={() => onSelect(row)}
                          onMouseEnter={event => placeTip(event.clientX, event.clientY, row)}
                          onMouseMove={event => placeTip(event.clientX, event.clientY, row)}
                          onMouseLeave={() => setHover(null)}
                        />
                      </g>
                    )
                  })}
                  <defs>
                    <pattern id="bm-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                      <rect width="6" height="6" fill="color-mix(in srgb, var(--dsw-alias-label-tertiary, #8a8a8e) 14%, transparent)" />
                      <line x1="0" y1="0" x2="0" y2="6" stroke="var(--dsw-alias-label-tertiary, #8a8a8e)" strokeWidth="1" />
                    </pattern>
                  </defs>
                </svg>
              </div>
            </div>
          </div>
      <div className={`bm-tip${hover === null ? '' : ' show'}`} style={{ left: hover?.left ?? 0, top: hover?.top ?? 0 }}>
        {hover !== null && <TooltipBody row={hover.row} t={t} />}
      </div>
    </div>
  )
}

/** The floating tooltip's contents for one row. */
function TooltipBody({ row, t }: { row: RowLike; t: TFn }): JSX.Element {
  const wait = rowWait(row)
  return (
    <>
      <div className="bm-tip-title">{row.short}</div>
      <div className="bm-tip-row"><span>{t('waterfall.own')}</span><b>{formatMs(rowOwn(row))} ms</b></div>
      <div className="bm-tip-row"><span>{t('waterfall.wait')}</span><b>{wait === null ? '—' : `${formatMs(wait)} ms`}</b></div>
      <div className="bm-tip-row"><span>{t('ranking.total')}</span><b>{formatMs(rowTotal(row))} ms</b></div>
      <div className="bm-tip-row"><span>{t('kpi.total')}</span><b>{formatMs(rowEnd(row) ?? 0)} ms</b></div>
      <div className="bm-tip-row"><span>{t(`precision.${row.precision}`)}</span><b>{row.precision === 'exact' ? '✓' : '≈'}</b></div>
      {row.error !== undefined && <div className="bm-tip-row"><span>{t('detail.errors')}</span><b>!</b></div>}
    </>
  )
}

/**
 * Top rows, switchable between own work and total time.
 */
export function Ranking(props: {
  rows: readonly RowLike[]
  t: TFn
  threshold: number
  critical: Set<string>
  selectedId: string | null
  scope: RowScope
  onSelect: (row: RowLike) => void
}): JSX.Element {
  const { rows, t, threshold, critical, selectedId, scope, onSelect } = props
  const [by, setBy] = useState<'own' | 'total'>('own')
  const ranked = useMemo(() => rows
    .filter(row => row.status !== 'disabled' && inScope(row, scope))
    .map(row => ({ row, value: by === 'own' ? rowOwn(row) : rowTotal(row) }))
    .sort((left, right) => right.value - left.value)
    .slice(0, 10), [rows, by, scope])
  const max = Math.max(1, ranked[0]?.value ?? 1)

  return (
    <>
      <div className="bm-card-head">
        <div className="bm-card-title">{t('ranking.title')}</div>
        {scope !== 'all' && <div className="bm-card-hint">{t(`filter.${scope}`)}</div>}
        <div className="bm-card-tools">
          <div className="bm-seg">
            <button type="button" aria-pressed={by === 'own'} onClick={() => setBy('own')}>{t('ranking.own')}</button>
            <button type="button" aria-pressed={by === 'total'} onClick={() => setBy('total')}>{t('ranking.total')}</button>
          </div>
        </div>
      </div>
      {ranked.length === 0
        ? <div className="bm-card-hint" style={{ padding: '2px 14px 16px' }}>{t('ranking.empty')}</div>
        : (
          <div className="bm-rank">
            {ranked.map(({ row, value }) => (
              <div
                key={row.id}
                className="bm-rank-row"
                role="button"
                tabIndex={0}
                onClick={() => onSelect(row)}
                onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') onSelect(row) }}
                style={{ cursor: 'pointer', borderRadius: 6 }}
              >
                <div className={`bm-rank-name${critical.has(row.id) ? ' critical' : ''}`} title={row.name}>{row.short}</div>
                <div className="bm-rank-bar">
                  <div
                    className={`bm-rank-fill${row.precision !== 'exact' ? ' estimated' : ''}${value > threshold ? ' slow' : ''}`}
                    style={{ width: `${Math.max(1.5, (value / max) * 100)}%`, opacity: selectedId === row.id ? 1 : 0.92 }}
                  />
                </div>
                <div className="bm-rank-value bm-mono">{formatMs(value)}</div>
              </div>
            ))}
          </div>
        )}
    </>
  )
}

/**
 * Boot totals over time, with the heaviest rows stacked underneath.
 */
export function Trend(props: { boots: readonly BootRecord[]; t: TFn }): JSX.Element {
  const { boots, t } = props
  const containerRef = useRef<HTMLDivElement>(null)
  const width = useWidth(containerRef)
  const height = 168
  const pad = { left: 34, right: 8, top: 10, bottom: 18 }
  const order = useMemo(() => boots.slice().reverse(), [boots])
  const series = useMemo(() => trendSeries(boots, 5), [boots])
  const totals = order.map(record => record.totalMs ?? 0)
  const perceivedValues = order.map(record => perceivedTotalMs(record))
  const perceivedPoints = perceivedValues
    .map((value, index) => (value === null ? null : { value, index }))
    .filter((entry): entry is { value: number; index: number } => entry !== null)
  const showPerceived = perceivedPoints.length >= 2

  const stacks: number[][] = []
  const cumulative = new Array(order.length).fill(0)
  for (let seriesIndex = 0; seriesIndex < series.length; seriesIndex += 1) {
    const values = series[seriesIndex].values
    const lower = [...cumulative.slice(0, order.length)]
    for (let index = 0; index < order.length; index += 1) {
      cumulative[index] = (cumulative[index] ?? 0) + (values[index] ?? 0)
    }
    stacks.push(lower)
  }

  const max = Math.max(
    1,
    ...totals,
    ...cumulative.slice(0, order.length),
    ...(showPerceived ? perceivedPoints.map(point => point.value) : []),
  )
  const innerW = Math.max(1, width - pad.left - pad.right)
  const innerH = height - pad.top - pad.bottom
  const step = order.length > 1 ? innerW / (order.length - 1) : 0
  const xAt = (index: number): number => pad.left + (order.length > 1 ? index * step : innerW / 2)
  const yAt = (value: number): number => pad.top + innerH - (value / max) * innerH
  const ticks = niceTicks(max, 3)

  const line = totals.map((value, index) => `${index === 0 ? 'M' : 'L'}${xAt(index).toFixed(1)},${yAt(value).toFixed(1)}`).join(' ')
  const perceivedLine = perceivedPoints
    .map((point, idx) => `${idx === 0 ? 'M' : 'L'}${xAt(point.index).toFixed(1)},${yAt(point.value).toFixed(1)}`)
    .join(' ')

  return (
    <>
      <div className="bm-card-head">
        <div className="bm-card-title">{t('trend.title')}</div>
        <div className="bm-card-tools bm-legend">
          {showPerceived && <span className="bm-chip perceived">{t('trend.perceived')}</span>}
          <span className="bm-chip">{t('trend.total')}</span>
        </div>
      </div>
      {order.length < 2
        ? <div className="bm-card-hint" style={{ padding: '2px 14px 16px' }}>{t('trend.empty')}</div>
        : (
          <>
            <div className="bm-legend-stack">
              {series.map((entry, index) => (
                <span key={entry.id}><i style={{ background: areaColor(index) }} />{entry.short}</span>
              ))}
            </div>
            <div className="bm-trend" ref={containerRef}>
              <svg width={Math.max(1, width)} height={height} role="img" aria-label={t('trend.title')}>
                {ticks.map(tick => (
                  <g key={tick}>
                    <line className="axis" x1={pad.left} x2={pad.left + innerW} y1={yAt(tick)} y2={yAt(tick)} opacity={tick === 0 ? 1 : 0.5} />
                    <text className="label" x={pad.left - 6} y={yAt(tick) + 3} textAnchor="end">{formatMs(tick)}</text>
                  </g>
                ))}
                {series.map((entry, seriesIndex) => {
                  const lower = stacks[seriesIndex] ?? new Array(order.length).fill(0)
                  const top = lower.map((value, index) => value + (entry.values[index] ?? 0))
                  const path = [
                    ...top.map((value, index) => `${index === 0 ? 'M' : 'L'}${xAt(index).toFixed(1)},${yAt(value).toFixed(1)}`),
                    ...[...lower].reverse().map((value, backIndex) => `L${xAt(order.length - 1 - backIndex).toFixed(1)},${yAt(value).toFixed(1)}`),
                    'Z',
                  ].join(' ')
                  return <path key={entry.id} className="area" d={path} fill={areaFill(seriesIndex)} stroke="none" />
                })}
                {showPerceived && <path className="line-perceived" d={perceivedLine} />}
                <path className="line" d={line} />
                {showPerceived && perceivedPoints.map(point => (
                  <circle key={`p-${point.index}`} className="dot-perceived" cx={xAt(point.index)} cy={yAt(point.value)} r={order.length > 12 ? 1.8 : 2.6}>
                    <title>{`${t('trend.perceived')}: ${formatDuration(point.value)} · ${order[point.index].bootId}`}</title>
                  </circle>
                ))}
                {totals.map((value, index) => (
                  <circle key={index} className="dot" cx={xAt(index)} cy={yAt(value)} r={order.length > 12 ? 2 : 3}>
                    <title>{`${formatDuration(value)} · ${order[index].bootId}`}</title>
                  </circle>
                ))}
                <text className="label" x={pad.left} y={height - 4}>{order[0]?.startedAt?.slice(5, 10) ?? ''}</text>
                <text className="label" x={pad.left + innerW} y={height - 4} textAnchor="end">{order[order.length - 1]?.startedAt?.slice(5, 10) ?? ''}</text>
              </svg>
            </div>
          </>
        )}
    </>
  )
}

/**
 * A tiny history line for the detail drawer.
 */
export function Sparkline(props: { values: readonly number[]; threshold: number }): JSX.Element {
  const { values, threshold } = props
  const width = 320
  const height = 54
  const max = Math.max(1, ...values)
  const step = values.length > 1 ? width / (values.length - 1) : 0
  const points = values.map((value, index) => `${index === 0 ? 'M' : 'L'}${(index * step).toFixed(1)},${(height - (value / max) * (height - 6) - 3).toFixed(1)}`).join(' ')
  return (
    <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img">
      <line x1={0} x2={width} y1={height - 3} y2={height - 3} stroke="var(--dsw-alias-border-l2, rgba(0,0,0,0.1))" strokeWidth="1" />
      {threshold > 0 && threshold < max && (
        <line x1={0} x2={width} y1={height - (threshold / max) * (height - 6) - 3} y2={height - (threshold / max) * (height - 6) - 3}
          stroke="var(--dsw-alias-state-error-primary, #d92d20)" strokeWidth="1" strokeDasharray="3 3" opacity="0.6" />
      )}
      <path d={points} fill="none" stroke="var(--dsw-alias-brand-primary, #4C7DFF)" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
      {values.map((value, index) => (
        <circle key={index} cx={index * step} cy={height - (value / max) * (height - 6) - 3} r={2.2}
          fill="var(--dsw-alias-bg-layer-1, #fff)" stroke="var(--dsw-alias-brand-primary, #4C7DFF)" strokeWidth="1.4" vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  )
}
