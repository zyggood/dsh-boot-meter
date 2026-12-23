/**
 * The mini summary rendered inside this bundle's card on the Plugins page.
 *
 * It answers "is the last boot slow, and who is responsible?" without leaving
 * the page, then offers the one useful action: open the dashboard.
 */
import { useEffect, useState } from 'react'

import { fetchList } from './api'
import type { BootSummary, ListAnswer } from './model'
import { bootBreakdown, formatDuration, formatMs, median, perceivedTotalMs, stampOf } from './model'
import type { TFn } from './charts'

/**
 * @param props.view - `summary` renders one line, `page` the fuller block.
 * @param props.open - opens the dashboard; the caller owns `ctx.layout`.
 */
export function MiniCard(props: { t: TFn; view?: 'summary' | 'page'; open: () => void }): JSX.Element {
  const { t, view = 'page', open } = props
  const [answer, setAnswer] = useState<ListAnswer | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    fetchList(controller.signal).then(setAnswer, error => {
      if ((error as Error)?.name !== 'AbortError') setFailed(true)
    })
    return () => controller.abort()
  }, [])

  if (failed) return <div className="bm-mini"><span className="bm-card-hint">{t('state.error.title')}</span></div>
  if (answer === null) return <div className="bm-mini"><span className="bm-card-hint">{t('state.loading')}</span></div>
  if (answer.boots.length === 0) {
    return <div className="bm-mini"><span className="bm-card-hint">{t('mini.none')}</span></div>
  }

  const latest: BootSummary = answer.boots[0]
  const breakdown = bootBreakdown(latest)
  const usePerceived = breakdown.perceivedMs !== null
  const headline = usePerceived ? breakdown.perceivedMs : latest.totalMs
  const baseline = median(answer.boots.slice(1).map(entry => (usePerceived ? perceivedTotalMs(entry) : entry.totalMs)))
  const slowest = latest.slowest?.[0]
  const delta = typeof headline === 'number' && baseline !== null ? headline - baseline : null

  return (
    <div className="bm-mini">
      <div className="bm-mini-line">
        <b className="bm-mono">{formatDuration(headline)}</b>
        <span className="bm-mono">
          {stampOf(latest.startedAt)}
          {delta !== null && (
            <span className={`bm-delta ${delta > 0 ? 'up' : 'down'}`} style={{ marginLeft: 6 }}>
              {delta > 0 ? '↑' : '↓'} {formatDuration(Math.abs(delta))}
            </span>
          )}
        </span>
      </div>
      {view === 'page' && (
        <div className="bm-mini-list">
          {usePerceived && breakdown.hostMs !== null && (
            <div className="bm-mini-row">
              <span>{t('breakdown.host')}</span>
              <em>{formatDuration(breakdown.hostMs)}</em>
            </div>
          )}
          {(latest.slowest ?? []).map(entry => (
            <div key={entry.id} className="bm-mini-row">
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.short}</span>
              <em>{formatMs(entry.ownMs ?? entry.ownRange?.max)} ms</em>
            </div>
          ))}
          <div className="bm-mini-row">
            <span>{t('kpi.overhead')}</span>
            <em>{formatMs(latest.overheadMs)} ms</em>
          </div>
        </div>
      )}
      {view === 'summary' && slowest !== undefined && (
        <div className="bm-card-hint">{t('mini.slowest', { name: slowest.short, ms: formatMs(slowest.ownMs ?? slowest.ownRange?.max) })}</div>
      )}
      <div className="bm-mini-actions">
        <button type="button" className="bm-btn primary" onClick={open}>{t('mini.open')}</button>
      </div>
    </div>
  )
}