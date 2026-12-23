# 启动分析（Boot meter）— 细节

`dsh-boot-meter` 只回答一个问题，并且给出证据：**这次启动里，哪些插件行花掉了时间，我们有多确定？** 采集在宿主侧完成，展示在 Web 客户端。

## 它做什么

每次启动产出一条记录：

- 进程启动的墙钟时间、DSH 版本、profile、平台、Node/Electron 版本、插件行总数；
- 阶段时间点：Host 进程启动（零点）、桌面外壳预启动窗口（`shellPreHostMs`，仅 Desktop）、加载器开始、本插件的观测起点、就绪（`appReady`），以及窗口首次可见首帧（`interfaceReadyAt`）；
- 每个插件行一条：id、模块名、短名、起止时间、自身耗时、等依赖耗时、状态、报错摘要、精度档位；
- 关键链：真正把就绪时间往后推的那一串行；
- 本插件在启动路径上的自身开销，以及就绪之后"组装记录"的耗时。

仪表盘另外提供：KPI 行（有外壳/窗口数据时显示**体感启动**并与同样含体感数据的最近记录对比中位数，否则显示 Host 启动耗时；其余为最慢行、行计数、自身开销与 Host 插件加载总耗时）、**全链路耗时拆解**三段比例条（桌面外壳 / Host 插件加载 / 窗口呈现）、启动瀑布、Top-10 排行（自身/总耗时切换）、趋势图（总耗时折线 + 可选的体感总耗时虚线 + 主要行的堆叠面积）、插件详情抽屉（历史、中位数、P90、等过哪些服务、最近报错、跳到插件页里这个包自己的页面——插件页挂载后走它的 `pluginNavigation`，否则直接切到插件面板，跳转同时关闭抽屉）。瀑布还能只看官方（`@deepseek-ai/` 自带包以及 `cordis:*` 框架分组行）或第三方行，并按启动顺序、自身耗时、总耗时、等依赖或名称排序；抽屉从桌面标题栏下方展开，点抽屉外任意位置即关闭。

## 怎么测的

DSH 的加载器在同一个 tick 里为所有行创建 Entry 并**并发导入**。对每一行，Cordis 会派发：

| 事件 | 本插件把它理解为 |
|---|---|
| `internal/plugin` | fiber 已创建 —— 该行"挂载"（模块已导入完） |
| `internal/status` PENDING→LOADING | 它依赖的服务就绪，回调即将执行 |
| `internal/status` LOADING→ACTIVE/FAILED | 回调（含返回的 Promise）已结束 |

因此每一行都能拆成：

```
mountAt ──(waitMs)──▶ applyStartAt ──(ownMs)──▶ applyEndAt
```

`waitMs` 是等依赖，`ownMs` 是自身耗时。两端都来自事件时间戳，**不需要被测插件做任何配合**。

中间那段（Node 的 ESM 解析与编译）无法归到某一行，只以 `blindWindowMs` 汇总：本插件能看见之前，加载器已经忙了多久。

### 三档精度

| 档位 | 何时 | 界面表现 |
|---|---|---|
| `exact` | 所有迁移都被观测到 | 实测条形 |
| `partial` | 只有一端实测（本插件挂载时该行还在 LOADING 或 PENDING） | 有界的那一端用虚线收口 |
| `estimated` | 本插件挂载前该行已 ACTIVE/FAILED | 斜纹窗口 `[加载器开始, 观测起点]` |

**LOADING 中的行不会被当成"已结束"**：它的结束仍然会被测到，所以"早启动、慢完成"的插件不会丢。当只有一端是界时，`waitMs`/`ownMs` 给区间，不给点值。

### 关键链

只有**已解析的服务归属**才产生边（`provider → consumer`），数据来自活的注册表而不是声明里的 `inject`。从最后结束的行出发，沿"在消费者开始前就结束"的 provider 回溯。没有 provider 的行就是链的起点——"恰早一点结束"不是因果，**不做纯时间回溯**。链里含非精确行时，整条链标为估算，并用虚线段画出。

## 数据与隐私

- 存在本地 `$DSH_HOME/state/boot-meter/boots-<profile>.jsonl`，一行一次启动，最后一行最新；保留最新 `keep` 条。
- 后置补齐的数据——就绪后异步探测到的 `shellPreHostMs`，以及窗口首次可见首帧上报的 `interfaceReadyAt`（首次写入生效）——均以 `{"kind":"patch",…}` **追加**写入，读取时合并，启动行本身永不重写。
- `disabled` 行只存 `{id, name, status}`。
- 不向任何地方发送数据；路由注册在 DSH 自己的 `/api` 通道上，只有 owner peer 能访问。
- 不加提示词、不加工具、不改上下文、不写会话事件：模型看不到它。

## 配置

`keep`（50）、`slowThresholdMs`（300）、`regressionRatio`（1.5）。**不导出 Schemastery schema**：该包不在加载器的依赖图里，引入它等于给"被测的启动路径"增加模块求值。配置用纯 JS 归一，非法值回落默认并写进记录的 `notes`。

## 路由

| 路由 | 请求体 | 返回 |
|---|---|---|
| `POST /api/dsh-boot-meter/list` | `{}` 或 `{limit}` | `{ boots: BootSummary[], config, latest, current }` |
| `POST /api/dsh-boot-meter/detail` | `{bootId?}` | 完整记录（省略则取最新） |
| `POST /api/dsh-boot-meter/plugin` | `{id, limit?}` | 某个行的 `{ points[], stats, regression }` |
| `POST /api/dsh-boot-meter/client-ready` | `{bootId?, surface?}` | 追加首次可见首帧补丁行（首次写入生效，重复上报返回 `recorded: false`） |

## 限制

- **重组不是一次启动**：在已经提交就绪的进程里安装/重载本插件时，没有"启动"可测。这种挂载**不写记录**，等下一次真正启动。否则仪表盘会把进程运行时长当成启动耗时（这正是开发过程中实测发现并修掉的一个缺陷）。
- **比本插件更早导入的行测不到**：它们的耗时只能给区间，并如实标注。把本 bundle 放在 `dsh.profile.bundles` 最前面可以让"精确"的行最多。
- **模块导入耗时不可归因**：`blindWindowMs` 是诚实的聚合量，不是某个插件的数字。
- **`shellPreHostMs` 仅 Desktop 可用且尽力而为**：`lib/shell-start.js` 在 `appReady` 后异步读取父进程 OS 启动时间（Windows 用 `powershell.exe`，Linux 读 `/proc/<ppid>/stat`，macOS 用 `ps`），仅接受名称匹配 Electron/DSH 且差值在 120 秒内的结果；Web/CLI 模式或探测失败时记 `null`。
- **`interfaceReadyAt` 是宿主侧时刻且首次写入生效**：客户端入口在 `visibilityState === 'visible'` 且等一帧 `requestAnimationFrame` 后自动上报，因此包含前端插件加载与首帧渲染耗时（Desktop 上会晚于 Win32 `window.show()` 数秒）；后续打开仪表盘不会覆盖首次值；ACP profile 没有这个信号，记 `null`。
- **同 profile 多进程**会写同一个文件：写入是单次 `appendFile`（实践中整行落盘），轮转是尽力而为；Windows 上 `rename` 被占用时降级为"本次不轮转"，不抛错。
- **私有字段**：报错取 `fiber._error`，加载器锚点取 `loader.envData.startTime`；两处读取都有保护，未来 DSH 改结构只会让某个字段降级，不会让插件失败。
- **单次样本**：一次启动只是一次观测。冷缓存、首次下载、杀毒扫描都会影响数字，请看中位数，不要看单次。

## 实测开销

| 项目 | 实测值 |
|---|---|
| `apply` + 全部生命周期回调 | **1.8–4.7 ms** 每次启动（281–325 行，DSH 0.3.0-rc.4 / Windows） |
| 加载器需先导入的模块图 | 3 个小 ESM 文件（`lib/index.js`、`lib/config.js`、`lib/rows.js`），与其它约 280–320 个 entry 并发导入；`lib/shell-start.js` 仅在 `appReady` 后动态加载 |
| 就绪后的记录组装 | 60–80 ms（`finalizeMs`），完全在启动路径之外 |
| 存储 | 就绪后一次 `appendFile`，随后尽力轮转 |

启用/停用的墙钟对比被启动方差淹没（14 次配对启动，总耗时 6.4s–10.1s，中位数差 74ms），因此本插件报告**自己的插桩开销**，不去声称一个它分辨不出来的墙钟差值。

## 截图

| 浅色 | 深色 |
|---|---|
| ![仪表盘（浅色）](screenshots/dashboard-light.png) | ![仪表盘（深色）](screenshots/dashboard-dark.png) |

![插件页里的卡片](screenshots/plugins-card.png)
