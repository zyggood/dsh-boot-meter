/**
 * The dashboard's stylesheet, injected as one `<style>` element by `apply`.
 *
 * Only DSH design variables are used for colour, so light, dark and every
 * shipped theme follow automatically; the fallbacks exist so the sheet stays
 * readable if a token is renamed in a future release. Motion uses the shared
 * `--ds-transition-duration` / `--ds-ease-in-out` so the page moves like the
 * rest of the app.
 */
export const STYLES = `
.bm-page {
  /* The main panel is a fixed-height flex column with overflow hidden, so the
     page owns the scroll: without this the lower cards are clipped and no
     scrollbar appears. */
  box-sizing: border-box;
  height: 100%;
  /* A flex item's automatic minimum size is its content; without this the page
     would grow past the panel instead of scrolling inside it. */
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  padding: 20px 24px 48px;
  color: var(--dsw-alias-label-primary, #1d1d1f);
  background: var(--dsw-alias-bg-layer-2, transparent);
}
/* The query container sits on the content column: container-type makes an
   element the containing block for fixed descendants, and the drawer must stay
   fixed to the viewport while this page scrolls. */
.bm-inner { container-type: inline-size; max-width: 1180px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
.bm-mono { font-variant-numeric: tabular-nums; font-feature-settings: "tnum" 1; }

.bm-head { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px 16px; }
.bm-headline { flex: 1 1 260px; min-width: 0; }
.bm-title { margin: 0; font-size: 19px; font-weight: 600; line-height: 26px; letter-spacing: -0.01em; }
.bm-sub { margin: 3px 0 0; font-size: 12.5px; line-height: 18px; color: var(--dsw-alias-label-tertiary, #8a8a8e); }
.bm-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }

.bm-select, .bm-btn {
  appearance: none;
  height: 30px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-md, 8px);
  border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.12));
  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--dsw-alias-label-primary, #1d1d1f);
  font: inherit;
  font-size: 12.5px;
  line-height: 28px;
  cursor: pointer;
  transition: background-color var(--ds-transition-duration, 160ms) var(--ds-ease-in-out, ease),
              border-color var(--ds-transition-duration, 160ms) var(--ds-ease-in-out, ease);
}
.bm-select { padding-right: 24px; background-image: linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%); background-position: calc(100% - 13px) 13px, calc(100% - 8px) 13px; background-size: 5px 5px, 5px 5px; background-repeat: no-repeat; }
.bm-btn:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,0.05)); }
.bm-btn:focus-visible, .bm-select:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #4C7DFF); outline-offset: 1px; }
.bm-btn.primary { border-color: transparent; background: var(--dsw-alias-brand-primary, #4C7DFF); color: var(--dsw-alias-label-primary-inverted, #fff); }
.bm-btn.primary:hover { filter: brightness(1.06); }

.bm-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(196px, 1fr)); gap: 10px; }
.bm-kpi {
  padding: 12px 14px 13px;
  border-radius: var(--dsw-radius-lg, 12px);
  border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.1));
  background: var(--dsw-alias-bg-layer-1, #fff);
  display: flex; flex-direction: column; gap: 2px; min-width: 0;
}
.bm-kpi-label { font-size: 11.5px; line-height: 16px; color: var(--dsw-alias-label-tertiary, #8a8a8e); }
.bm-kpi-value { display: flex; align-items: baseline; gap: 6px; font-size: 24px; line-height: 30px; font-weight: 600; letter-spacing: -0.02em; }
.bm-kpi-value small { font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-tertiary, #8a8a8e); letter-spacing: 0; }
.bm-kpi-hint { font-size: 11.5px; line-height: 16px; color: var(--dsw-alias-label-tertiary, #8a8a8e); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bm-delta { font-size: 12px; font-weight: 600; padding: 1px 6px; border-radius: 999px; }
.bm-delta.up { color: var(--dsw-alias-state-error-primary, #d92d20); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 12%, transparent); }
.bm-delta.down { color: var(--dsw-alias-state-success-primary, #12a150); background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #12a150) 12%, transparent); }
.bm-delta.flat { color: var(--dsw-alias-label-secondary, #515154); background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.04)); }

.bm-card {
  border-radius: var(--dsw-radius-lg, 12px);
  border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.1));
  background: var(--dsw-alias-bg-layer-1, #fff);
  overflow: hidden;
}
.bm-card-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 12px 14px 10px; }
.bm-card-title { font-size: 13px; font-weight: 600; line-height: 20px; }
.bm-card-hint { font-size: 11.5px; color: var(--dsw-alias-label-tertiary, #8a8a8e); }
.bm-card-tools { margin-left: auto; display: flex; align-items: center; gap: 6px; }

.bm-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 11.5px; color: var(--dsw-alias-label-secondary, #515154); }
.bm-chip { display: inline-flex; align-items: center; gap: 5px; }
.bm-chip::before { content: ""; width: 10px; height: 10px; border-radius: 3px; background: var(--dsw-alias-state-business-primary, #4C7DFF); }
.bm-chip.wait::before { background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4C7DFF) 22%, transparent); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-business-primary, #4C7DFF) 45%, transparent); }
.bm-chip.estimated::before { background: repeating-linear-gradient(45deg, var(--dsw-alias-label-tertiary, #8a8a8e) 0 2px, transparent 2px 5px); border: 1px dashed var(--dsw-alias-label-tertiary, #8a8a8e); }
.bm-chip.critical::before { border-radius: 50%; background: var(--dsw-alias-state-warn-primary, #e0a300); }
.bm-chip.perceived::before { height: 0; border-radius: 0; background: transparent; border-top: 2px dashed var(--dsw-alias-state-warn-primary, #e0a300); }

.bm-e2e { padding: 0 14px 13px; display: flex; flex-direction: column; gap: 9px; }
.bm-e2e-bar {
  display: flex;
  height: 12px;
  gap: 2px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.05));
}
.bm-e2e-seg { height: 100%; min-width: 6px; transition: width var(--ds-transition-duration, 220ms) var(--ds-ease-in-out, ease); }
.bm-e2e-seg.shell { background: var(--dsw-alias-state-warn-primary, #e0a300); }
.bm-e2e-seg.host { background: var(--dsw-alias-state-business-primary, #4C7DFF); }
.bm-e2e-seg.window { background: var(--dsw-alias-state-success-primary, #12a150); }
.bm-e2e-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px; font-size: 11.5px; color: var(--dsw-alias-label-secondary, #515154); }
.bm-e2e-item { display: inline-flex; align-items: center; gap: 6px; }
.bm-e2e-item i { width: 9px; height: 9px; border-radius: 3px; flex: none; }
.bm-e2e-item i.shell { background: var(--dsw-alias-state-warn-primary, #e0a300); }
.bm-e2e-item i.host { background: var(--dsw-alias-state-business-primary, #4C7DFF); }
.bm-e2e-item i.window { background: var(--dsw-alias-state-success-primary, #12a150); }
.bm-e2e-item b { color: var(--dsw-alias-label-primary, #1d1d1f); font-weight: 600; }
.bm-e2e-item small { color: var(--dsw-alias-label-tertiary, #8a8a8e); font-size: 11px; }

.bm-seg { display: inline-flex; padding: 2px; gap: 2px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.05)); }
.bm-seg button { border: 0; background: transparent; color: var(--dsw-alias-label-secondary, #515154); font: inherit; font-size: 11.5px; line-height: 20px; padding: 0 9px; border-radius: 999px; cursor: pointer; transition: background-color var(--ds-transition-duration, 160ms) var(--ds-ease-in-out, ease); }
.bm-seg button[aria-pressed="true"] { background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #1d1d1f); box-shadow: 0 1px 2px rgba(0,0,0,0.08); }

.bm-wf { position: relative; }
.bm-wf-scroll { max-height: min(58vh, 560px); overflow: auto; padding: 0 14px 10px; scrollbar-width: thin; }
.bm-wf-grid { display: grid; grid-template-columns: 188px minmax(0, 1fr); column-gap: 10px; align-items: stretch; }
.bm-wf-labels { display: flex; flex-direction: column; }
.bm-wf-label { display: flex; align-items: center; gap: 6px; height: 20px; padding: 0 3px; border-radius: 4px; font-size: 11.5px; color: var(--dsw-alias-label-secondary, #515154); overflow: hidden; cursor: pointer; }
.bm-wf-label span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bm-wf-label:hover, .bm-wf-label.active { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,0.04)); }
.bm-wf-label.critical { color: var(--dsw-alias-label-primary, #1d1d1f); font-weight: 600; }
.bm-wf-label.estimated span { opacity: 0.72; }
.bm-wf-dot { width: 5px; height: 5px; border-radius: 50%; flex: none; background: transparent; }
.bm-wf-label.critical .bm-wf-dot { background: var(--dsw-alias-state-warn-primary, #e0a300); }
.bm-wf-track { position: relative; }
.bm-wf-axis { height: 22px; position: sticky; top: 0; z-index: 2; background: var(--dsw-alias-bg-layer-1, #fff); }
.bm-wf-row { height: 20px; position: relative; }
.bm-wf-hit { fill: transparent; cursor: pointer; }
.bm-wf-row:hover .bm-wf-hit, .bm-wf-row.active .bm-wf-hit { fill: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,0.04)); }
.bm-wf-bar { pointer-events: none; transform-box: fill-box; transform-origin: left center; animation: bm-grow var(--ds-transition-duration, 220ms) var(--ds-ease-in-out, ease) both; }
.bm-wf-tick { stroke: var(--dsw-alias-border-l2, rgba(0,0,0,0.1)); stroke-width: 1; }
.bm-wf-gridline { stroke: var(--dsw-alias-border-l2, rgba(0,0,0,0.08)); stroke-width: 1; stroke-dasharray: 2 4; }
.bm-wf-now { stroke: var(--dsw-alias-label-tertiary, #8a8a8e); stroke-width: 1; stroke-dasharray: 3 3; }
.bm-wf-mark { font-size: 9.5px; fill: var(--dsw-alias-label-tertiary, #8a8a8e); }
.bm-wf-value { font-size: 9.5px; fill: var(--dsw-alias-label-secondary, #515154); }

.bm-tip {
  position: absolute; z-index: 8; pointer-events: none;
  min-width: 168px; max-width: 280px;
  padding: 8px 10px; border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-1, #fff);
  border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.12));
  box-shadow: 0 8px 24px rgba(0,0,0,0.14);
  font-size: 11.5px; line-height: 17px; color: var(--dsw-alias-label-primary, #1d1d1f);
  opacity: 0; transform: translateY(2px);
  transition: opacity var(--ds-transition-duration, 160ms) var(--ds-ease-in-out, ease),
              transform var(--ds-transition-duration, 160ms) var(--ds-ease-in-out, ease);
}
.bm-tip.show { opacity: 1; transform: translateY(0); }
.bm-tip-title { font-weight: 600; margin-bottom: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bm-tip-row { display: flex; justify-content: space-between; gap: 12px; color: var(--dsw-alias-label-secondary, #515154); }
.bm-tip-row b { color: var(--dsw-alias-label-primary, #1d1d1f); font-weight: 600; }

.bm-rank { display: flex; flex-direction: column; gap: 6px; padding: 2px 14px 14px; }
.bm-rank-row { display: grid; grid-template-columns: 152px minmax(0, 1fr) 64px; gap: 10px; align-items: center; font-size: 11.5px; }
.bm-rank-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary, #515154); }
.bm-rank-name.critical { color: var(--dsw-alias-label-primary, #1d1d1f); font-weight: 600; }
.bm-rank-bar { height: 10px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.05)); overflow: hidden; }
.bm-rank-fill { height: 100%; border-radius: 999px; background: var(--dsw-alias-state-business-primary, #4C7DFF); transform-origin: left center; animation: bm-grow-x var(--ds-transition-duration, 220ms) var(--ds-ease-in-out, ease) both; }
.bm-rank-fill.slow { background: var(--dsw-alias-state-error-primary, #d92d20); }
.bm-rank-fill.estimated { background: repeating-linear-gradient(45deg, color-mix(in srgb, var(--dsw-alias-state-business-primary, #4C7DFF) 55%, transparent) 0 4px, color-mix(in srgb, var(--dsw-alias-state-business-primary, #4C7DFF) 25%, transparent) 4px 8px); }
.bm-rank-value { text-align: right; color: var(--dsw-alias-label-primary, #1d1d1f); }

.bm-trend { padding: 0 14px 12px; }
.bm-trend svg { display: block; width: 100%; overflow: visible; }
.bm-trend .axis { stroke: var(--dsw-alias-border-l2, rgba(0,0,0,0.1)); stroke-width: 1; }
.bm-trend .label { font-size: 9.5px; fill: var(--dsw-alias-label-tertiary, #8a8a8e); }
.bm-trend .line { fill: none; stroke: var(--dsw-alias-state-business-primary, #4C7DFF); stroke-width: 1.8; }
.bm-trend .line-perceived { fill: none; stroke: var(--dsw-alias-state-warn-primary, #e0a300); stroke-width: 1.6; stroke-dasharray: 4 3; }
.bm-trend .dot { fill: var(--dsw-alias-bg-layer-1, #fff); stroke: var(--dsw-alias-state-business-primary, #4C7DFF); stroke-width: 1.5; }
.bm-trend .dot-perceived { fill: var(--dsw-alias-bg-layer-1, #fff); stroke: var(--dsw-alias-state-warn-primary, #e0a300); stroke-width: 1.4; }
.bm-trend .area { animation: bm-fade var(--ds-transition-duration, 220ms) var(--ds-ease-in-out, ease) both; }
.bm-legend-stack { display: flex; flex-wrap: wrap; gap: 8px; padding: 0 14px 8px; font-size: 11px; color: var(--dsw-alias-label-secondary, #515154); }
.bm-legend-stack i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 4px; }

.bm-drawer {
  position: fixed; z-index: 40;
  /* Start below the desktop caption row: the drawer's close button must not
     overlap the window controls, and the drawer must not cover them. Fullscreen
     reports a zero chrome top, and the Web defines neither variable, so the
     drawer still reaches the top edge there. */
  top: var(--dsh-frame-chrome-top, var(--dsh-frame-top-clearance, 0px));
  right: 0; bottom: 0; width: 376px; max-width: 92vw;
  background: var(--dsw-alias-bg-layer-1, #fff);
  border-left: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.12));
  box-shadow: -12px 0 32px rgba(0,0,0,0.12);
  transform: translateX(102%);
  transition: transform var(--ds-transition-duration-slow, var(--ds-transition-duration, 240ms)) var(--ds-ease-in-out, ease);
  display: flex; flex-direction: column;
}
.bm-drawer.open { transform: translateX(0); }
.bm-drawer-head { display: flex; align-items: flex-start; gap: 10px; padding: 14px 14px 10px; border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.08)); }
.bm-drawer-title { flex: 1; min-width: 0; }
.bm-drawer-title h3 { margin: 0; font-size: 13.5px; font-weight: 600; line-height: 20px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bm-drawer-title p { margin: 2px 0 0; font-size: 11px; color: var(--dsw-alias-label-tertiary, #8a8a8e); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bm-drawer-body { padding: 12px 14px 20px; overflow: auto; display: flex; flex-direction: column; gap: 12px; font-size: 12px; }
.bm-section-label { font-size: 11.5px; color: var(--dsw-alias-label-tertiary, #8a8a8e); margin-bottom: 4px; }
.bm-stat-row { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.bm-stat { padding: 8px 10px; border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.04)); }
.bm-stat b { display: block; font-size: 15px; font-weight: 600; }
.bm-stat span { font-size: 10.5px; color: var(--dsw-alias-label-tertiary, #8a8a8e); }
.bm-inject { display: flex; flex-wrap: wrap; gap: 4px; }
.bm-tag { font-size: 10.5px; padding: 1px 6px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.05)); color: var(--dsw-alias-label-secondary, #515154); }
.bm-alert { padding: 8px 10px; border-radius: var(--dsw-radius-md, 8px); font-size: 11.5px; line-height: 17px;
  color: var(--dsw-alias-state-warn-primary, #8a5a00); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #e0a300) 12%, transparent); }
.bm-alert.error { color: var(--dsw-alias-state-error-primary, #a8071a); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 10%, transparent); }
.bm-errors { display: flex; flex-direction: column; gap: 4px; }
.bm-errors code { font-size: 10.5px; line-height: 15px; word-break: break-word; color: var(--dsw-alias-label-secondary, #515154); }

.bm-state { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 42px 24px; text-align: center; }
.bm-state h3 { margin: 0; font-size: 14px; font-weight: 600; }
.bm-state p { margin: 0; max-width: 460px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary, #515154); }
.bm-state small { color: var(--dsw-alias-label-tertiary, #8a8a8e); font-size: 11.5px; }
.bm-skel { width: 100%; max-width: 720px; display: flex; flex-direction: column; gap: 8px; }
.bm-skel i { display: block; height: 10px; border-radius: 999px; background: linear-gradient(90deg, var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.05)) 25%, var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,0.08)) 37%, var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.05)) 63%); background-size: 400% 100%; animation: bm-shimmer 1.4s var(--ds-ease-in-out, ease) infinite; }

.bm-mini { display: flex; flex-direction: column; gap: 8px; padding: 2px 0 6px; font-size: 12px; }
.bm-mini-line { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.bm-mini-line b { font-size: 15px; font-weight: 600; }
.bm-mini-line span { color: var(--dsw-alias-label-tertiary, #8a8a8e); }
.bm-mini-list { display: flex; flex-direction: column; gap: 3px; }
.bm-mini-row { display: flex; justify-content: space-between; gap: 12px; color: var(--dsw-alias-label-secondary, #515154); }
.bm-mini-row em { font-style: normal; color: var(--dsw-alias-label-primary, #1d1d1f); font-variant-numeric: tabular-nums; }
.bm-mini-actions { display: flex; gap: 8px; align-items: center; }

@keyframes bm-grow { from { transform: scaleX(0); } to { transform: scaleX(1); } }
@keyframes bm-grow-x { from { transform: scaleX(0); } to { transform: scaleX(1); } }
@keyframes bm-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes bm-shimmer { 0% { background-position: 100% 0; } 100% { background-position: 0 0; } }

@media (prefers-reduced-motion: reduce) {
  .bm-wf-bar, .bm-rank-fill, .bm-trend .area { animation: none; }
  .bm-drawer, .bm-btn, .bm-select, .bm-seg button { transition: none; }
  .bm-skel i { animation: none; }
}
@container (max-width: 640px) {
  .bm-wf-grid { grid-template-columns: 132px minmax(0, 1fr); }
  .bm-rank-row { grid-template-columns: 110px minmax(0, 1fr) 52px; }
}
@media (max-width: 720px) {
  .bm-page { padding: 14px 14px 32px; }
  .bm-drawer { width: 100%; max-width: 100%; }
}
`
