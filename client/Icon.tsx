/**
 * The sidebar entry's icon: a stopwatch dial around three waterfall bars.
 *
 * It inherits `currentColor`, so the sidebar's selected state and both themes
 * apply without a second asset.
 */
export function PanelIcon(props: { size?: number; active?: boolean }): JSX.Element {
  const size = typeof props.size === 'number' ? props.size : 18
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
      <circle cx="12" cy="13.4" r="7.4" stroke="currentColor" strokeWidth="1.6" opacity="0.9" />
      <path d="M12 3.4v2.4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M9.6 2.4h4.8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <g strokeWidth="1.7" strokeLinecap="round" opacity={props.active === true ? 1 : 0.86}>
        <path d="M8.6 10.4h2.6" stroke="currentColor" />
        <path d="M8.6 13.4h5.8" stroke="currentColor" />
        <path d="M8.6 16.4h4.2" stroke="currentColor" />
      </g>
    </svg>
  )
}