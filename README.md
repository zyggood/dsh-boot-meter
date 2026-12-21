# Boot meter

English | [中文](README.zh-CN.md)

Records how long every DeepSeek Harness boot takes, which plugin rows spent
that time, and whether a plugin got slower — then shows it as a waterfall
dashboard in the sidebar.

Host-only. One plugin row: no tool, no prompt sentence, no context rewrite, no
preset hook. The model cannot see it.

![Boot timing dashboard, light theme](docs/screenshots/dashboard-light.png)

<sub>Also captured: [dark theme](docs/screenshots/dashboard-dark.png) and the
[bundle card on the Plugins page](docs/screenshots/plugins-card.png).</sub>

## What you get

- **Sidebar → Boot timing**: a full dashboard. KPI row (total time against the
  median of the last ten boots, slowest row, row counts, this plugin's own
  cost), a boot waterfall with *waiting for dependencies* and *own work* as two
  segments per row, the critical chain highlighted, a Top-10 ranking, a trend
  chart, and a per-row history drawer. Click the row's label or its bar to open
  the drawer; click anywhere outside it (or press Esc) to close it.
- **Filter and order the waterfall**: *All / Official / Third-party* narrows the
  rows to DSH's `@deepseek-ai/` bundles and cordis' own `cordis:*` framework rows, or to
  everything else, and the sort menu
  orders them by boot order, own time, total time, dependency wait, or name.
  The choice is remembered per browser.
- **Plugins page → this bundle's card**: the last boot, the three slowest rows,
  and a button that opens the dashboard.
- One JSONL record per boot in `~/.dsh/state/boot-meter/boots-<profile>.jsonl`,
  keeping the newest 50 by default.

## Install

```sh
dsh plugin install dsh-boot-meter          # registry
# or, from a checkout:
dsh plugin install file:/path/to/dsh-boot-meter
```

Enable the bundle in the profile (`dsh` → Plugins), then restart. The first
record is written when that startup finishes.

### Get exact numbers for more rows

A plugin cannot observe rows imported before itself. Put this bundle **first**
in the profile's `dsh.profile.bundles` list:

```json
{ "dsh": { "profile": { "bundles": ["dsh-boot-meter", "@deepseek-ai/dsh-base", "..."] } } }
```

Rows that were already running when the meter mounted are still reported, but
marked `estimated` / `partly exact` with a two-sided range instead of a
measurement.

## Configuration

| Key | Default | Range | Meaning |
|---|---|---|---|
| `keep` | `50` | 1–500 | boots retained per profile |
| `slowThresholdMs` | `300` | 0–60000 | a row above this is drawn as slow |
| `regressionRatio` | `1.5` | 1–10 | a row this many times its median is called a regression |

```yaml
- id: boot-meter
  name: dsh-boot-meter
  config:
    keep: 30
    slowThresholdMs: 250
```

No schema is exported on purpose: `@deepseek-ai/schemastery` is not part of the
Loader's dependency graph, and importing it would add module work to the very
startup path this plugin measures. Invalid values fall back to the defaults and
are reported in the record's `notes`.

## What is measured, and how sure it is

| Time | Meaning | Precision |
|---|---|---|
| `phases.loaderStart` | Loader constructed | exact |
| `phases.observedFrom` | this plugin's own mount | exact |
| `phases.ready` | launcher committed readiness (`appReady`) | exact |
| row `mountAt` | the row's fiber was created | exact when observed, else range |
| row `applyStartAt` | the row stopped waiting and started | exact when observed, else range |
| row `applyEndAt` | the row's callback settled | exact when observed |
| `ownMs` / `waitMs` | callback time / dependency wait | exact, or a range when one side is a bound |
| `phases.interfaceReadyAt` | a dashboard page reported in | exact host receive time |

Every row carries `precision` (`exact` / `partial` / `estimated`) and the boot
carries the worst of them. See `docs/DETAIL.md` §Limits for what this can never
show.

Measured on DSH 0.3.0-rc.4 (Windows, 281 rows): **1.8–4.2 ms** of startup-path
work per boot, self-reported in every record. The dashboard shows that number
as "this plugin's cost".

## Host routes

`POST /api/dsh-boot-meter/{list,detail,plugin,client-ready}` on DSH's shared
`/api` channel, owner-peer only, `{ ok, value } | { ok: false, error }` envelope.
