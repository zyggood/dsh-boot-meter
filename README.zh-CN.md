# 启动分析（Boot meter）

记录 DeepSeek Harness 每次启动的总耗时、每个插件行花了多少时间、以及哪个插件变慢了，并在侧边栏用瀑布图仪表盘展示出来。

纯宿主插件：**一个行，不加工具、不加提示词、不改上下文、不挂预设**。模型看不到它。

![启动分析仪表盘（浅色）](docs/screenshots/dashboard-light.png)

<sub>另有 [深色主题](docs/screenshots/dashboard-dark.png) 与
[插件页卡片](docs/screenshots/plugins-card.png)。</sub>

## 你会得到什么

- **左侧栏 →「启动分析」**：整页仪表盘。KPI 行（有外壳/窗口数据时显示**体感启动**并与同样含体感数据的最近记录对比中位数，否则显示 Host 启动耗时；其余为最慢行、行计数、本插件自身开销及 Host 插件加载总耗时）、**全链路耗时拆解**三段比例条（桌面外壳 / Host 插件加载 / 窗口呈现）、启动瀑布（每行两段：等依赖 + 自身耗时，高亮关键链）、Top-10 排行、趋势图（有体感数据时叠加虚线）、插件详情抽屉（历史折线、中位数/P90、等过哪些服务、最近报错、跳转插件页）。点行的名称或色条都能打开抽屉；点抽屉外面或按 Esc 关闭。
- **筛选和排序**：瀑布表头可在「全部 / 官方 / 第三方」之间切换——官方指 `@deepseek-ai/` 下的内置插件行，以及 `cordis:*` 这类框架自带的分组行；其余都算第三方；排序支持启动顺序、自身耗时、总耗时、等依赖、名称。选择会按浏览器记住。
- **插件页里本插件的卡片**：上次体感启动总耗时（含拆解数据时附带 Host 插件加载耗时）、最慢的三个行、"打开仪表盘"按钮。
- 每次启动一条 JSONL：`~/.dsh/state/boot-meter/boots-<profile>.jsonl`，默认保留最近 50 次。

## 安装

```sh
dsh plugin --profile web add dsh-boot-meter
# 或者从本地目录：
dsh plugin install file:/path/to/dsh-boot-meter
```

在插件页启用，然后重启。第一次记录会在该次启动完成后写入。

### 想让更多行是"精确"的

插件无法观测比自己更早导入的行。把本 bundle 放到 profile 的
`dsh.profile.bundles` **最前面**：

```json
{ "dsh": { "profile": { "bundles": ["dsh-boot-meter", "@deepseek-ai/dsh-base", "..."] } } }
```

本插件挂载时已经在跑的行仍然会被记录，但会标成 `估算` / `部分精确`，并给出区间而不是测量值。

## 配置

| 键 | 默认 | 范围 | 含义 |
|---|---|---|---|
| `keep` | `50` | 1–500 | 每个 profile 保留多少次启动 |
| `slowThresholdMs` | `300` | 0–60000 | 超过多少毫秒算"慢行" |
| `regressionRatio` | `1.5` | 1–10 | 达到中位数的多少倍算"变慢" |

```yaml
- id: boot-meter
  name: dsh-boot-meter
  config:
    keep: 30
    slowThresholdMs: 250
```

故意不导出 schema：`@deepseek-ai/schemastery` 不在加载器的依赖图里，引入它等于给被测的启动路径增加模块求值。非法值回落默认，并写进记录的 `notes`。

## 测什么，以及有多确定

| 时间 | 含义 | 精度 |
|---|---|---|
| `phases.shellPreHostMs` | 桌面外壳预启动窗口（Electron 启动 → 拉起 Host，就绪后异步探测） | 精确的 OS 进程启动时间差（仅 Desktop；Web/CLI 为 `null`） |
| `phases.loaderStart` | 加载器构造 | 精确 |
| `phases.observedFrom` | 本插件挂载 | 精确 |
| `phases.ready` | launcher 提交就绪（`appReady`） | 精确 |
| 行 `mountAt` | 该行 fiber 创建 | 观测到即精确，否则区间 |
| 行 `applyStartAt` | 该行结束等依赖、开始执行 | 观测到即精确，否则区间 |
| 行 `applyEndAt` | 该行回调结束 | 观测到即精确 |
| `ownMs` / `waitMs` | 自身耗时 / 等依赖 | 精确；一端为界时给区间 |
| `phases.interfaceReadyAt` | 窗口首次可见并完成首帧渲染（`visibilitychange` + `rAF` 自动上报，首次写入生效） | 宿主收包时刻，精确 |

每个行带 `precision`（`exact` / `partial` / `estimated`），整次启动取最差的一档。能力的边界见 `docs/DETAIL.zh-CN.md` 的「限制」。

在 DSH 0.3.0-rc.4（Windows，281–325 行）上实测：每次启动的**启动路径开销 1.8–4.7 ms**，这个数字由插件自己测量并写进每条记录，仪表盘的「本插件开销」就是它。`lib/shell-start.js` 仅在 `appReady` **之后**动态加载，不增加任何启动路径开销。

## 宿主接口

`POST /api/dsh-boot-meter/{list,detail,plugin,client-ready}`，挂在 DSH 共享的
`/api` 通道上，仅 owner peer 可访问，统一 `{ ok, value } | { ok: false, error }` 信封。

## DSH Plugin 收录声明

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
