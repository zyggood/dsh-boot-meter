# Boot meter — detail

`dsh-boot-meter` answers one question with evidence: **which plugin rows spent
this boot, and how sure are we?** It records the whole boot on the Host and
renders it in the Web client.

## What it does

Each startup produces one record:

- wall clock of process start, DSH version, profile, platform, Node/Electron
  version, and how many plugin rows the tree contained;
- phase timestamps: Host process start (zero), optional desktop shell
  pre-host window (`shellPreHostMs`), Loader start, the moment this plugin
  began observing, readiness (`appReady`), and auto-reported first visible
  window frame (`interfaceReadyAt`);
- one row per plugin entry: id, module name, version-agnostic short name,
  start/end timestamps, own work, dependency wait, status, error summary, and
  a precision tier;
- the critical chain — the rows whose end actually pushed readiness out;
- this plugin's own cost on the startup path, plus the cost of assembling the
  record after readiness.

The dashboard adds: a KPI row (**Perceived boot** vs recent perceived boots
when desktop shell or window-paint data is present — otherwise Host total —
plus slowest row, row counts, and own cost with the Host plugins total), an
**End-to-end breakdown** 3-segment bar (*Desktop shell* / *Host plugins* /
*Window paint*), the boot waterfall, a Top-10 ranking switchable between own
and total time, a trend chart (boot total line, optional dashed perceived-total
line, plus a stacked area of the heaviest rows), and a per-row drawer with
history, median, P90, the services it waited for, recent errors and a jump to
that bundle's page under Plugins — through the Plugin Manager's
`pluginNavigation` when it is mounted, otherwise the Plugins panel — which also
closes the drawer. The waterfall can also narrow to official rows —
`@deepseek-ai/` bundles plus cordis' `cordis:*` framework rows — or to
third-party rows, and order them by boot order, own time, total time,
dependency wait or name; the drawer starts below the desktop caption and closes
when the page outside it is pressed.

## How it measures

DSH's Loader creates every configured row in the same tick and imports them
concurrently. For each row, Cordis emits:

| Event | Taken to mean |
|---|---|
| `internal/plugin` | the fiber exists — the row "mounted" (module already imported) |
| `internal/status` PENDING→LOADING | the row's required services resolved; its callback is about to run |
| `internal/status` LOADING→ACTIVE/FAILED | the callback (including a returned promise) settled |

So per row:

```
mountAt ──(waitMs)──▶ applyStartAt ──(ownMs)──▶ applyEndAt
```

`waitMs` is dependency waiting, `ownMs` is the plugin's own work. Both come from
event timestamps, so no instrumented release of the measured plugin is needed.

The gap in the middle — Node's ESM resolution and compilation — cannot be
attributed to one row. It is reported only as `blindWindowMs`: how long the
Loader was already busy before this plugin could observe anything.

### Precision tiers

| Tier | When | What the UI shows |
|---|---|---|
| `exact` | every transition observed | a measured bar |
| `partial` | one end observed (row still LOADING or PENDING when the meter mounted) | a bar with a dashed cap on the bounded end |
| `estimated` | row already ACTIVE/FAILED before the meter mounted | a hatched window `[Loader start, observer mount]` |

A LOADING row is *not* treated as finished: its end is still measured, so a slow
early plugin is reported instead of lost. `waitMs`/`ownMs` become ranges when
one side is a bound, never a point estimate.

### Critical chain

Only resolved service ownership creates an edge (`provider → consumer`), read
from the live registry rather than from declared `inject`. Starting at the row
that finished last, the chain walks back through providers that finished before
their consumer started. A row with no resolved provider ends the chain at
itself: "finished slightly earlier" is not causality, so there is no
time-based backtracking. If the chain contains a non-exact row, the chain is
labelled estimated and drawn with a dashed segment.

## Data and privacy

- Stored locally in `$DSH_HOME/state/boot-meter/boots-<profile>.jsonl`, one line
  per boot, newest last; the newest `keep` boots are retained.
- Late facts — `shellPreHostMs` from the out-of-band parent shell probe, and
  `interfaceReadyAt` from the window's first visible frame (write-once) — are
  appended as `{"kind":"patch",…}` lines and merged on read, so the boot line
  itself is never rewritten.
- `disabled` rows are stored as `{id, name, status}` only.
- Nothing is sent anywhere. The routes are registered on DSH's own `/api`
  channel and only an owner peer can reach them.
- No prompt, no tool, no context, no session event: the model never sees this
  plugin.

## Configuration

`keep` (50), `slowThresholdMs` (300), `regressionRatio` (1.5). No Schemastery
schema: the package is not in the Loader's dependency graph, so a schema would
add module work to the startup path being measured. Values are normalized in
plain JS; invalid ones fall back and are listed in the record's `notes`.

## Routes

| Route | Body | Answer |
|---|---|---|
| `POST /api/dsh-boot-meter/list` | `{}` or `{limit}` | `{ boots: BootSummary[], config, latest, current }` |
| `POST /api/dsh-boot-meter/detail` | `{bootId?}` | the full record (latest when `bootId` is omitted) |
| `POST /api/dsh-boot-meter/plugin` | `{id, limit?}` | `{ points[], stats, regression }` for one row |
| `POST /api/dsh-boot-meter/client-ready` | `{bootId?, surface?}` | appends the first-visible window patch (write-once; returns `recorded: false` if already set) |

## Limits

- **A recomposition is not a boot.** Installing the bundle (or reloading its
  row) into a process that already committed readiness mounts this plugin with
  no startup left to measure. That mount records nothing — the next real launch
  does. Without this rule the dashboard would show the process's uptime as
  "startup time".
- **Rows imported before this plugin** cannot be observed. Their timings are
  bounded windows, marked as such. Listing the bundle first in
  `dsh.profile.bundles` maximizes the exact set.
- **Module import time is not attributable.** `blindWindowMs` is the honest
  aggregate, not a per-plugin number.
- **`shellPreHostMs` is Desktop-only and best-effort.** After `appReady`,
  `lib/shell-start.js` asynchronously inspects the parent process's OS start
  time (`powershell.exe` on Windows, `/proc/<ppid>/stat` on Linux, `ps` on
  macOS). It only accepts parent names matching Electron/DSH and deltas within
  120 s; Web/CLI launches and failed probes record `null`.
- **`interfaceReadyAt` is host-side and write-once.** The client entry
  automatically reports after `visibilityState === 'visible'` plus one
  `requestAnimationFrame`, once client plugins initialize. That includes
  frontend hydration, plugin load, and request latency (so on Desktop it can
  trail Win32 `window.show()` by a few seconds). Subsequent dashboard visits do
  not overwrite the first recorded timestamp; ACP has no such signal and
  reports `null`.
- **Multiple processes on one profile** append to one file. Writes are single
  `appendFile` calls (lines stay intact in practice) but rotation is
  best-effort; a refused Windows rename degrades to "not rotated" instead of
  throwing.
- **Private fields.** The collector reads `fiber._error` for failure text and
  `loader.envData.startTime` for the Loader anchor. Both reads are guarded; a
  future release that removes them degrades a field, never the plugin.
- **Single sample.** One boot is one observation. Cold caches, first-time
  downloads and antivirus scans move numbers; compare medians, not single runs.

## Overhead, as measured

| Cost | Measured |
|---|---|
| `apply` + every lifecycle callback | **1.8–4.7 ms** per boot (281–325 rows, DSH 0.3.0-rc.4 on Windows) |
| module graph the Loader must import first | three small ESM files (`lib/index.js`, `lib/config.js`, `lib/rows.js`), imported concurrently with ~280–320 other entries; `lib/shell-start.js` loads dynamically only after `appReady` |
| record assembly after readiness | 60–80 ms (`finalizeMs`), entirely off the startup path |
| storage | one `appendFile` after readiness, then a best-effort rotation |

The enable/disable wall-clock comparison is dominated by boot variance
(6.4 s–10.1 s across fourteen paired launches, median difference 74 ms), so
this plugin reports its own instrumented cost instead of claiming a
wall-clock delta it cannot resolve.

## Screenshots

| Light | Dark |
|---|---|
| ![Dashboard, light theme](screenshots/dashboard-light.png) | ![Dashboard, dark theme](screenshots/dashboard-dark.png) |

![The bundle card on the Plugins page](screenshots/plugins-card.png)
