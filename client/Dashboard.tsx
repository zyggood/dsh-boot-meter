/**
 * The full-page dashboard: toolbar, KPIs, waterfall, ranking, trend, and the
 * per-row drawer.
 *
 * Data flow is deliberately simple: the page loads the recent boots once, keeps
 * the six newest records for the trend, and fetches a row's history only when
 * the drawer opens. Boot history is append-only, so there is nothing to poll.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import { BootMeterError, fetchDetail, fetchList, fetchPlugin, reportClientReady } from './api'
import { EndToEndBreakdown, Kpis, Ranking, Sparkline, Trend, Waterfall, type TFn } from './charts'
import type { BootRecord, BootSummary, ListAnswer, PluginAnswer, RowLike, RowScope, RowSort } from './model'
import { clockOf, formatDuration, formatMs, markdownReport, perceivedTotalMs, rowOwn, rowTotal, stampOf } from './model'

/** Slots this page is registered into, shared with `index.tsx`. */
export const PANEL_ID = 'dsh-boot-meter'
const TREND_BOOTS = 6
const VIEW_KEY = 'dsh-boot-meter.view'

/** Remember the last row filter and ordering, so reopening the panel feels stable. */
function storedView(): { scope: RowScope; sort: RowSort } {
  const fallback: { scope: RowScope; sort: RowSort } = { scope: 'all', sort: 'boot' }
  try {
    const raw = localStorage.getItem(VIEW_KEY)
    if (raw === null) return fallback
    const parsed = JSON.parse(raw) as { scope?: string; sort?: string }
    const scope: RowScope = parsed.scope === 'official' || parsed.scope === 'third' ? parsed.scope : 'all'
    const sort: RowSort = parsed.sort === 'own' || parsed.sort === 'total' || parsed.sort === 'wait' || parsed.sort === 'name' ? parsed.sort : 'boot'
    return { scope, sort }
  } catch {
    return fallback
  }
}

type PageState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; list: ListAnswer; boots: BootRecord[]; record: BootRecord | null }

/**
 * Build the page component around the navigation the client module supplies.
 * @param t - the bound translate function.
 * @param openPlugins - hands one package name to the Plugins page; `false`
 * when the app refused, so the drawer can say so instead of closing silently.
 * @returns the page component.
 */
export function makeDashboard(t: TFn, openPlugins: (packageName: string) => boolean): () => JSX.Element {
  return function DashboardPage(): JSX.Element {
    const [state, setState] = useState<PageState>({ kind: 'loading' })
    const [selectedId, setSelectedId] = useState<string | null>(null)
    const [row, setRow] = useState<RowLike | null>(null)
    const [history, setHistory] = useState<{ status: 'idle' | 'loading' | 'ready' | 'error'; value: PluginAnswer | null }>({ status: 'idle', value: null })
    const [notice, setNotice] = useState<string | null>(null)
    const [initialView] = useState(storedView)
    const [scope, setScope] = useState<RowScope>(initialView.scope)
    const [sort, setSort] = useState<RowSort>(initialView.sort)
    const abortRef = useRef<AbortController | null>(null)
    const detailAbortRef = useRef<AbortController | null>(null)
    const pluginAbortRef = useRef<AbortController | null>(null)
    const drawerRef = useRef<HTMLElement | null>(null)

    const closeDrawer = useCallback(() => {
      pluginAbortRef.current?.abort()
      pluginAbortRef.current = null
      setRow(null)
      setSelectedId(null)
    }, [])

    const load = useCallback(async (wantedBootId?: string) => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      setState({ kind: 'loading' })
      try {
        const list = await fetchList(controller.signal)
        const ids = list.boots.slice(0, TREND_BOOTS).map(entry => entry.bootId)
        const extraPromise = wantedBootId !== undefined && !ids.includes(wantedBootId)
          ? fetchDetail(wantedBootId, controller.signal).catch(() => null)
          : Promise.resolve(null)
        const [details, extraTarget] = await Promise.all([
          Promise.all(ids.map(id => fetchDetail(id, controller.signal).catch(() => null))),
          extraPromise,
        ])
        const boots = details.filter((entry): entry is BootRecord => entry !== null)
        const target = wantedBootId !== undefined
          ? extraTarget ?? boots.find(entry => entry.bootId === wantedBootId) ?? boots[0]
          : boots[0]
        setState({ kind: 'ready', list, boots, record: target ?? null })
        if (target !== undefined) reportClientReady(list.current ?? list.latest ?? target.bootId)
      } catch (error) {
        if ((error as Error)?.name === 'AbortError') return
        const message = error instanceof BootMeterError ? error.message : String((error as Error)?.message ?? error)
        setState({ kind: 'error', message })
      }
    }, [])

    useEffect(() => {
      void load()
      return () => {
        abortRef.current?.abort()
        detailAbortRef.current?.abort()
        pluginAbortRef.current?.abort()
      }
    }, [load])

    const onSelectBoot = useCallback(async (bootId: string) => {
      if (state.kind !== 'ready') return
      detailAbortRef.current?.abort()
      detailAbortRef.current = null
      const cached = state.boots.find(entry => entry.bootId === bootId)
      if (cached !== undefined) {
        setState(prev => (prev.kind === 'ready' ? { ...prev, record: cached } : prev))
        return
      }
      const controller = new AbortController()
      detailAbortRef.current = controller
      try {
        const record = await fetchDetail(bootId, controller.signal)
        setState(prev => (prev.kind === 'ready' ? { ...prev, record } : prev))
      } catch (error) {
        if ((error as Error)?.name === 'AbortError') return
        setNotice(t('state.error.body'))
      }
    }, [state, t])

    const onSelectRow = useCallback((selected: RowLike) => {
      pluginAbortRef.current?.abort()
      const controller = new AbortController()
      pluginAbortRef.current = controller
      setSelectedId(selected.id)
      setRow(selected)
      setHistory({ status: 'loading', value: null })
      fetchPlugin(selected.id, controller.signal)
        .then(value => setHistory({ status: 'ready', value }))
        .catch((error: unknown) => {
          if ((error as Error)?.name === 'AbortError') return
          setHistory({ status: 'error', value: null })
        })
    }, [])

    const exportJson = useCallback(() => {
      if (state.kind !== 'ready' || state.record === null) return
      const blob = new Blob([JSON.stringify(state.record, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${state.record.bootId}.json`
      anchor.click()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
    }, [state])

    const copyMarkdown = useCallback(() => {
      if (state.kind !== 'ready' || state.record === null) return
      const text = markdownReport(state.record, t, state.list.config.slowThresholdMs)
      const done = (): void => {
        setNotice(t('toolbar.copied'))
        setTimeout(() => setNotice(null), 1600)
      }
      if (navigator.clipboard?.writeText !== undefined) void navigator.clipboard.writeText(text).then(done, () => setNotice(null))
    }, [state, t])

    useEffect(() => {
      if (row === null) return
      const onKey = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') {
          closeDrawer()
        }
      }
      window.addEventListener('keydown', onKey)
      return () => window.removeEventListener('keydown', onKey)
    }, [row, closeDrawer])

    useEffect(() => {
      try {
        localStorage.setItem(VIEW_KEY, JSON.stringify({ scope, sort }))
      } catch {
        // Private mode or a full quota: the current choice still applies to this page.
      }
    }, [scope, sort])

    useEffect(() => {
      if (row === null) return
      /**
       * Close on a press outside the drawer. Rows are exempt: pressing one
       * should switch the drawer to that row, not close and reopen it.
       */
      const onPointerDown = (event: PointerEvent): void => {
        const target = event.target
        if (!(target instanceof Element)) return
        if (drawerRef.current?.contains(target) === true) return
        if (target.closest('.bm-wf-row, .bm-wf-label, .bm-rank-row') !== null) return
        closeDrawer()
      }
      document.addEventListener('pointerdown', onPointerDown, true)
      return () => document.removeEventListener('pointerdown', onPointerDown, true)
    }, [row, closeDrawer])

    if (state.kind === 'loading') {
      return (
        <div className="bm-page">
          <div className="bm-inner">
            <PageHead t={t} />
            <div className="bm-card">
              <div className="bm-state">
                <div className="bm-skel"><i /><i style={{ width: '86%' }} /><i style={{ width: '62%' }} /></div>
                <small>{t('state.loading')}</small>
              </div>
            </div>
          </div>
        </div>
      )
    }

    if (state.kind === 'error') {
      return (
        <div className="bm-page">
          <div className="bm-inner">
            <PageHead t={t} />
            <div className="bm-card">
              <div className="bm-state">
                <h3>{t('state.error.title')}</h3>
                <p>{t('state.error.body')}</p>
                <small>{state.message}</small>
                <button type="button" className="bm-btn primary" onClick={() => void load()}>{t('state.retry')}</button>
              </div>
            </div>
          </div>
        </div>
      )
    }

    if (state.boots.length === 0 || state.record === null) {
      return (
        <div className="bm-page">
          <div className="bm-inner">
            <PageHead t={t} />
            <div className="bm-card">
              <div className="bm-state">
                <h3>{t('state.empty.title')}</h3>
                <p>{t('state.empty.body')}</p>
                <small>{t('state.empty.hint')}</small>
                <button type="button" className="bm-btn" onClick={() => void load()}>{t('toolbar.refresh')}</button>
              </div>
            </div>
          </div>
        </div>
      )
    }

    const { record, list, boots } = state
    const config = list.config
    const critical = new Set(record.criticalPath ?? [])

    return (
      <div className="bm-page">
        <div className="bm-inner">
          <PageHead t={t}>
            <select
              className="bm-select bm-mono"
              value={record.bootId}
              onChange={event => void onSelectBoot(event.target.value)}
              aria-label={t('toolbar.boot')}
            >
              {list.boots.map((entry: BootSummary) => (
                <option key={entry.bootId} value={entry.bootId}>
                  {stampOf(entry.startedAt)} · {formatDuration(perceivedTotalMs(entry) ?? entry.totalMs)}
                </option>
              ))}
            </select>
            <button type="button" className="bm-btn" onClick={() => void load(record.bootId)}>{t('toolbar.refresh')}</button>
            <button type="button" className="bm-btn" onClick={exportJson}>{t('toolbar.export')}</button>
            <button type="button" className="bm-btn" onClick={copyMarkdown}>{t('toolbar.copy')}</button>
          </PageHead>

          {notice !== null && <div className="bm-alert">{notice}</div>}

          <Kpis record={record} history={list.boots.slice(0, 11)} t={t} ratio={config.regressionRatio} formatDelta={ms => (ms >= 0 ? '+' : '-') + formatDuration(Math.abs(ms))} />

          <EndToEndBreakdown record={record} t={t} />

          <div className="bm-card">
            <Waterfall
              record={record}
              t={t}
              threshold={config.slowThresholdMs}
              critical={critical}
              selectedId={selectedId}
              scope={scope}
              sort={sort}
              onScope={setScope}
              onSort={setSort}
              onSelect={onSelectRow}
            />
            <div className="bm-card-head" style={{ paddingTop: 0 }}>
              <div className="bm-card-hint">
                {t('critical.title')}: {record.criticalPath?.length ? record.criticalPath.map(id => id.split(':').pop()).join(' → ') : t('critical.none')}
              </div>
              {record.criticalEstimated && <div className="bm-alert" style={{ padding: '3px 8px' }}>{t('critical.estimated')}</div>}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 14 }}>
            <div className="bm-card" style={{ gridColumn: 'span 1' }}>
              <Ranking rows={record.rows} t={t} threshold={config.slowThresholdMs} critical={critical} selectedId={selectedId} scope={scope} onSelect={onSelectRow} />
            </div>
            <div className="bm-card">
              <Trend boots={boots} t={t} />
            </div>
          </div>

          {(record.notes ?? []).length > 0 && (
            <div className="bm-alert" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              {record.notes.map((note, index) => <span key={index}>· {note}</span>)}
            </div>
          )}
        </div>

        <aside className={`bm-drawer${row === null ? '' : ' open'}`} aria-hidden={row === null} ref={drawerRef}>
          {row !== null && (
            <RowDrawer
              row={row}
              record={record}
              history={history}
              t={t}
              threshold={config.slowThresholdMs}
              ratio={config.regressionRatio}
              onClose={closeDrawer}
              onOpenPlugins={() => {
                // Navigating away unmounts this page; dismissing the drawer
                // first keeps it from covering the Plugins page when the host
                // leaves the panel mounted underneath.
                if (openPlugins(row.name)) {
                  closeDrawer()
                  return
                }
                setNotice(t('detail.openPluginsFailed'))
              }}
            />
          )}
        </aside>
      </div>
    )
  }
}

/** Title, subtitle and the action slot. */
function PageHead({ t, children }: { t: TFn; children?: ReactNode }): JSX.Element {
  return (
    <div className="bm-head">
      <div className="bm-headline">
        <h1 className="bm-title">{t('page.title')}</h1>
        <p className="bm-sub">{t('page.subtitle')}</p>
      </div>
      {children !== undefined && <div className="bm-tools">{children}</div>}
    </div>
  )
}

/**
 * The right-hand drawer: current numbers, history, dependencies and errors.
 */
function RowDrawer(props: {
  row: RowLike
  record: BootRecord
  history: { status: 'idle' | 'loading' | 'ready' | 'error'; value: PluginAnswer | null }
  t: TFn
  threshold: number
  ratio: number
  onClose: () => void
  onOpenPlugins: () => void
}): JSX.Element {
  const { row, record, history, t, threshold, ratio, onClose, onOpenPlugins } = props
  const points = history.value?.points ?? []
  const values = points.map(point => point.ownMs ?? point.ownRange?.max ?? 0)
  const stats = history.value?.stats ?? null
  const regression = history.value?.regression ?? null
  const slow = rowOwn(row) > threshold
  return (
    <>
      <div className="bm-drawer-head">
        <div className="bm-drawer-title">
          <h3 title={row.name}>{row.short}</h3>
          <p>{row.name}</p>
        </div>
        <button type="button" className="bm-btn" onClick={onClose} aria-label={t('detail.close')}>✕</button>
      </div>
      <div className="bm-drawer-body">
        <div>
          <div className="bm-section-label">{t(`precision.${row.precision}`)}</div>
          <div className="bm-stat-row">
            <div className="bm-stat"><b className="bm-mono">{formatMs(rowOwn(row))}</b><span>{t('ranking.own')} (ms)</span></div>
            <div className="bm-stat"><b className="bm-mono">{formatMs(rowTotal(row))}</b><span>{t('ranking.total')} (ms)</span></div>
            <div className="bm-stat"><b className="bm-mono">{formatMs(row.waitMs ?? row.waitRange?.max)}</b><span>{t('waterfall.wait')} (ms)</span></div>
          </div>
        </div>

        {slow && <div className="bm-alert">{t('ranking.threshold', { ms: threshold })}</div>}
        {regression !== null && regression.verdict === 'regression' && (
          <div className="bm-alert">{t('detail.regression', { times: (Math.round(regression.ratio * 10) / 10).toString() })}</div>
        )}

        <div>
          <div className="bm-section-label">{t('detail.history')}</div>
          {history.status === 'error' && <div className="bm-card-hint">{t('detail.noData')}</div>}
          {history.status !== 'error' && values.length > 1 && <Sparkline values={values} threshold={threshold * ratio} />}
          {stats !== null && (
            <div className="bm-stat-row" style={{ marginTop: 6 }}>
              <div className="bm-stat"><b className="bm-mono">{formatMs(stats.median)}</b><span>{t('detail.median')}</span></div>
              <div className="bm-stat"><b className="bm-mono">{formatMs(stats.p90)}</b><span>{t('detail.p90')}</span></div>
              <div className="bm-stat"><b className="bm-mono">{formatMs(stats.max)}</b><span>{t('detail.max')}</span></div>
            </div>
          )}
          {history.status === 'ready' && stats === null && <div className="bm-card-hint">{t('detail.noData')}</div>}
          {history.status === 'loading' && <div className="bm-card-hint">{t('state.loading')}</div>}
        </div>

        <div>
          <div className="bm-section-label">{t('detail.inject')}</div>
          {(row.inject ?? []).length === 0
            ? <div className="bm-card-hint">{t('detail.injectNone')}</div>
            : <div className="bm-inject">{(row.inject ?? []).map(service => <span key={service} className="bm-tag">{service}</span>)}</div>}
        </div>

        <div>
          <div className="bm-section-label">{t('detail.errors')}</div>
          {row.error === undefined
            ? <div className="bm-card-hint">{t('detail.noErrors')}</div>
            : <div className="bm-errors"><code>{row.error}</code></div>}
          {points.filter(point => point.error !== null).slice(-3).map(point => (
            <div key={point.bootId} className="bm-errors"><code>{stampOf(point.startedAt)} · {point.error}</code></div>
          ))}
        </div>

        <div>
          <div className="bm-section-label">{clockOf(record.startedAt)} · {record.profile ?? '?'}</div>
          <button type="button" className="bm-btn" onClick={onOpenPlugins}>{t('detail.openPlugins')}</button>
        </div>
      </div>
    </>
  )
}
