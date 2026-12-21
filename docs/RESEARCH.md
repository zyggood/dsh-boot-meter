# dsh-boot-meter — 第 0 步调研报告

> 结论先行：DSH 的启动是**一个可精确观测的并发加载过程**。本插件能从 `internal/plugin` / `internal/status` 两个运行时事件拿到每个插件行"挂载 → 开始执行 → 就绪/失败"的**精确**时间戳，并用 `loader.envData.startTime`、`performance.timeOrigin`、`appReady` 补齐进程级与"启动完成"锚点。
> 唯一无法精确拿到的是**比本插件更早创建 fiber 的那一小部分行**（实测 59/235），它们只能"估算 + 标明上下界"。
> 实测还发现：在 desktop/web 这类 profile 上，启动总耗时几乎由单个慢插件决定（本机某次 8.18s 的冷启动里，`rea-mcp` 一个人占了 4.49s）——这正是本插件要回答的问题。

- 调研环境：Windows 11 + DeepSeek Harness Desktop **0.3.0-rc.4**（`@deepseek-ai/dsh` 0.3.0-rc.4，Electron 44.11.5 / Node 24.22.3），配置 `~/.dsh/profiles/desktop`（24 个 bundle）与 `~/.dsh/profiles/web`（2 个 bundle）。
- 源码依据：安装包 `resources/app.asar/dsh/node_modules/@deepseek-ai/*` 随包携带了 `src/*.ts`（未压缩），下文引用即指向这些文件；`dsh-context` 的安装版为 **0.95.3**（只带 `lib/`），代码形状对照 GitHub `bowenliang123/dsh-context` HEAD（0.97.0）。
- 实测方法：写了一个一次性探针插件（`%TEMP%\boot-probe\probe.js`，通过 `--patch` 临时插入一行，不改 profile、不改仓库文件），用 `dsh --profile web --port 0 --no-open` 真实启动一次，采集事件后打印 JSON。本文所有数字都来自这次真实启动。

---

## 1. 问题一：插件行（entry）的生命周期，以及能挂的钩子

### 1.1 完整链路（从配置到"服务真正挂上"）

```
profile 组合（bundle patch 层 → profile patch → --patch → telemetry）
  └─ boot()                                          dsh-app-boot/src/index.ts:1353
       ├─ new Context()                               → 根系 context（fiber.uid = 0）
       ├─ ctx.provide('dshHomePath' / 'dshPath')       dsh-app-boot/src/index.ts:1376
       ├─ ctx.plugin(Loader)                          → Loader 构造，envData.startTime = Date.now()
       │                                              cordis-plugin-loader/src/index.ts:80
       ├─ prepare(ctx)                                → 由 launcher 注入：
       │   ├─ profileContext / DSH_LAUNCH_ENVIRONMENT  dsh/src/profile-boot.ts:337,340
       │   ├─ PluginPackages                          dsh/src/profile-boot.ts:341
       │   └─ cmdlineArgs / appExit / appReady        dsh/src/profile-boot.ts:346
       ├─ mountRootInclude(...)                       → cordis:include 行（第一个 entry）
       │   └─ EntryGroup.update()                     cordis-plugin-loader/src/config/group.ts:86
       │        └─ Promise.all(ids → create())        ★ 同一个 tick 里为**所有行**建 Entry 并导入
       │             ├─ new Entry(loader)             → emit 'loader/entry-init'      entry.ts:60
       │             └─ entry.init() → _init()
       │                  ├─ await import(name)       ← **模块导入/编译（大头，无法单独计时）**
       │                  ├─ _patchContext([])        ← 配置解析 + 依赖重算
       │                  └─ ctx.registry.plugin(...) → new Fiber()
       │                       ├─ emit 'internal/plugin'(fiber)   fiber.ts:330（此刻 state = PENDING）
       │                       ├─ _checkImpl(inject…)  → 依赖是否就绪
       │                       └─ _refresh() → _setEpoch() → state = LOADING  （emit 'internal/status'）
       │                            └─ _reload() → await 插件回调（apply 的同步部分 + 返回的 Promise）
       │                                 → state = ACTIVE | FAILED        （emit 'internal/status'）
       └─ await ctx.get('loader')?.await()             dsh-app-boot/src/index.ts:1387
            └─ 等待所有 entry 的 _initTask / fiber.inertia 清空  tree.ts:110,117
       └─ auditStartupEntries(ctx)                     dsh-app-boot/src/index.ts:1389
  └─ runProfile 末尾：appReady.commit()               dsh/src/profile-boot.ts:356
```

关键点：

1. **"挂载" = fiber 创建**，事件是 `internal/plugin`，此时 `fiber.state === PENDING`（`fiber.ts:330` 的注释明确"保留初始通知中的 PENDING 视图"）。
2. **"开始执行" = PENDING → LOADING**，发生在 `_setEpoch`（`fiber.ts:652`）里，然后 `_reload()` 先 `await Promise.resolve()` 再调用插件回调（`fiber.ts:711-713`）。
3. **"就绪" = LOADING → ACTIVE**，发生在 `_reload()` **await 完插件回调之后**（`fiber.ts:724-731`）——所以异步 `apply` 返回的 Promise 完成才算 ACTIVE。失败则是 LOADING → FAILED（`fiber.ts:715-723`）。
4. `_updateState` 每次状态变化都 `emit('internal/status', fiber, oldState)`（`fiber.ts:609-614`），**这正是逐行计时的唯一精确来源**。
5. **"等依赖" = PENDING 的停留时间**：依赖服务由 `reflect.notify` 触发 `_checkImpl`，服务出现后才 `_refresh()`（`fiber.ts:625-650`）。因此 `applyStart - mount` 天然等于"等依赖耗时"。

### 1.2 可直接监听的事件（已核对声明）

| 事件 | 声明位置 | 载荷 | 用途 | 覆盖 |
|---|---|---|---|---|
| `loader/entry-init` | `cordis-plugin-loader/src/index.ts:27` | `entry` | 行被创建（配置解析完成，导入之前） | 仅"注册之后"的行 |
| `internal/plugin` | `cordis/src/events.ts:394` | `fiber` | 行挂载（fiber 创建，模块已导入） | 仅"注册之后"的行 |
| `internal/status` | `cordis/src/events.ts:396` | `fiber, oldState` | PENDING/LOADING/ACTIVE/FAILED/UNLOADING/DISPOSED 全部状态迁移 | 同上 |
| `internal/service` | `cordis/src/events.ts:398` | `name, value` | 服务注册/注销（可用于推导依赖图变化） | 同上 |
| `loader/partial-dispose` | `cordis-plugin-loader/src/index.ts:28` | `entry, legacy, active` | 部分配置重载 | 同上 |
| `loader/config-update` | `cordis-plugin-loader/src/index.ts:26` | — | 配置写回 | 同上 |
| `loader/patch-context` | `cordis-plugin-loader/src/index.ts:41` | `entry, next`（waterfall） | 配置解析前后的钩子 | 同上 |
| `internal/config` | `cordis/src/events.ts:419` | `fiber, next`（waterfall) | 每个 entry 的配置校验 | 同上 |
| `internal/dispatch` | `cordis/src/events.ts:427` | `mode, name, args, thisArg` | 旁路观察**所有**事件派发（含 `session/*`） | 同上，慎用：热路径 |
| **`appReady.onReady(cb)`** | `dsh-cmdline/src/index.ts:45-56` | 回调无参 | **launcher 提交"启动成功"后回调一次** | 全程（launcher 提供） |
| `webserver/entry-url` | `dsh-web-app/src/index.ts:238` | `rootUrl, entries` | web 界面地址发布（在 `loader.await()` 之后，见 :253-259） | web/desktop |

事件总线上所有 context 共享同一个 `EventsService` 实例（`cordis/src/context.ts:82`；`extend()` 只做原型继承，不新建 `events`），所以**在插件里 `ctx.on(...)` 注册的是全局监听**，能收到"任意行"的 `internal/*`。我们仍在 `apply` 内注册、并把 disposer 交给 fiber 生命周期（`ctx.on` 自动随 fiber 卸载），不在启动路径上留常驻监听（`finalize()` 后立即 `off`）。

**实测**（web profile，一次启动）：探针在 `apply` 中注册后共收到 `internal/plugin` 213 条、`internal/status` 431 条、`appReady` 1 条，覆盖 145 个 entry（235 个 entry 中有 90 个是 `disabled: true`，永远不会 mount）。

### 1.3 一个容易踩的坑

`internal/plugin` 对**子插件**也会触发：Loader 会让 `fiber.entry` 指向父 entry（`cordis-plugin-loader/src/index.ts:149-155`）。若不去重，一个 entry 会冒出多行。去重条件用 `fiber === fiber.entry.fiber`（只有 entry 的根 fiber 才是"行本体"）。

---

## 2. 问题二：先有鸡还是先有蛋——怎么测到比自己更早的插件

### 2.1 事实

- 本插件自己也是加载器加载的一行，`apply` 执行时，**比它早创建 fiber 的行已经走完生命周期**，事件不会再补发。
- 但 `EntryGroup.update()` 用 `Promise.all`（`group.ts:95`）在**同一个同步 tick** 里为所有行 `new Entry()` 并启动 `import()`，所以"行的创建"几乎同时发生，真正的先后只取决于**模块导入完成的速度**。
- 因此：我们的模块越小、越早被 import，覆盖的行越多。
- 实测（web profile，本插件探针被追加在 patch 层最后）：`uid = 63`，即 **59/235 行**先于我们出现 fiber；整次启动共 145 行产生过 fiber，其余 90 行是 `disabled` 或配置未通过。

**统一时间零点（评审修订 ①）**：本文、数据模型、仪表盘里的所有相对时间戳**一律以 `performance.timeOrigin`（进程启动）为 0**，单位 ms，保留 1 位小数；绝对墙钟时间只在展示层由 `timeOrigin + rel` 折算。前期草稿把"相对模块求值"的偏移（5223ms）当作绝对时间，已按本口径全部重算 —— 正确的 `appReady` 是 **8178.5ms**，不是 5225.8ms。

| 锚点 | 相对 `timeOrigin` | 精度 |
|---|---|---|
| 进程启动（`performance.timeOrigin`） | 0 | exact（进程级，亚毫秒） |
| Loader 构造（`loader.envData.startTime`） | 498.7 | exact（Date.now，毫秒级） |
| 本插件模块被求值（`tModule`） | 2952.7 | exact |
| 本插件 `apply` 开始（`tApply`） | 3082.1 | exact |
| 首个被观测行 mount | 3083.8 | exact |
| 最后一个被观测行 applyEnd | 8174.8 | exact |
| `loader.await()` 完成 | 8175.9 | exact |
| `appReady` 回调 | **8178.5** | exact |

### 2.2 方案与优先级（按收益排序）

**P1 —— 让自己尽量早挂载（必须做）**
- 宿主入口 `lib/index.js` 只依赖 Node 内置模块，**零第三方依赖、零副作用**，模块图极小（实测同类小插件的模块求值在 ~3s 内完成，早于 176 行）。
- **不声明 `inject`**：不因依赖而 PENDING（`ctx.get('...')` 都是可选读取），避开 `web-app`、`connection` 等大服务。
- `cordis.patch.yml` 只插一行；README 建议把本 bundle 放在 `dsh.profile.bundles` 的**最前面**（bundle 层越早，行在 include 列表里越靠前，import 启动越早）。这是唯一能显著扩大精确覆盖面的用户侧动作。

**P2 —— 从加载器/运行时状态倒推（必须做，标 `estimated`）**
- 遍历 `ctx.loader.entries()`（`tree.ts:101`），对每个行读取：`entry.id`、`entry.options.name`、`entry.disabled`、`entry.fiber?.state`、`entry.fiber?.uid`、`Object.keys(entry.fiber.inject)`、`entry.fiber._runner.epoch`。
- 在我们 `apply` 时刻**已经有 fiber** 的 59 行，**不能一律当成"已结束"**：按当时的 `fiber.state` 分三类接管（评审修订 ②，实测三类都存在）：

| apply 时刻状态 | 实测 | 处理方式 |
|---|---|---|
| ACTIVE / FAILED（2/3） | 56 行 | 两端都只能估算：`applyStartAt`/`applyEndAt ∈ [loaderStart, ourMount]`，取 `ourMount` 作上界；`precision: 'estimated'` |
| **LOADING（1）** | 2 行（其中 `include`） | **继续监听该 fiber 的 LOADING→ACTIVE/FAILED**：`applyEndAt` **精确**（`include` = 3813.7ms），`applyStartAt` 估算区间 `[loaderStart, ourMount]`；`precision: 'partial'`，`ownMs` 给上下界而不给点数 |
| **PENDING（0）** | 2 行（`timeout-policy`、`deliverable-file-references`） | mount 估算；但 PENDING→LOADING 与 LOADING→ACTIVE **都精确**（实测 3638.7→3683.8、3613.6→3638.0）；`waitMs` 只能给下界 |

- 这条接管规则是本次修订的关键：慢插件最可能恰好是"早启动、晚完成"的那一类，若只按"早于我就标结束"会把它们 **整条丢掉**。
- 用 `fiber.uid` 排序即可还原"创建先后"，不需要时间戳。

**P3 —— 进程级起点（必须做，作为全局基准）**
- `performance.timeOrigin`：Node/Electron 主进程的真实起点（毫秒内的亚毫秒精度）。
- `performance.now()`：单调时钟，用于所有相对时间。
- `loader.envData.startTime`（`cordis-plugin-loader/src/index.ts:80-82`）：**加载器**起点；`CORDIS_SHARED` 存在时它是父进程传入的共享值，可直接跨进程对齐。
- 兜底：`process.hrtime.bigint()`（探针验证与 `performance` 一致）。

**P4 —— 全部拿不到时（降级）**
- `ctx.get('loader')` / `performance` 都不可用的极端环境（例如被别的宿主裁剪过）：整条记录标 `precision: 'estimated'`，`startedAt` 用 `Date.now()`，并在 `notes` 里写明原因。仪表盘顶部显示"本次数据为估算"的角标。

### 2.3 精度标注规则（写进数据模型）

| 字段 | exact 条件 | 否则 |
|---|---|---|
| `phases.processStart / loaderStart / ready` | 来自 `performance` / `envData` / `appReady` | `estimated` |
| 行 `mountAt` | 收到该行 `internal/plugin` | `estimated` + `bounds` |
| 行 `applyStartAt` | 收到 PENDING→LOADING | 估算区间 `[loaderStart, ourMount]`（LOADING 接管行） |
| 行 `applyEndAt` | 收到 LOADING→ACTIVE/FAILED | `null` |
| 行 `ownMs` | 两端都 exact | 区间 `{min,max}`（不猜点值） |
| 行级 `precision` | 见下 | |
| `interfaceReadyAt` | web/desktop 收到客户端首次 ping | `null` |
| `overheadMs` | 本插件自身 self-timing | — |

行级 `precision` 只有三档，写进每条记录供 UI 标注：

- `exact`：mount、applyStart、applyEnd 全部实测；
- `partial`：至少一端实测（含 LOADING 接管行、PENDING 接管行）；
- `estimated`：全靠快照推断（apply 时已 ACTIVE/FAILED 的行）。

**明确不猜**：导入耗时（`entry-init → mount`）**不摊派**到具体插件；单行 `ownMs` 在只有一侧精确时给区间而不是点值；整条记录的 `precision` 取所有行里最差的一档，并在 `precisionNotes` 里写明原因（例如"59 行在本插件挂载前已就绪"）。

---

## 3. 问题三：串行还是并发？"自身耗时"与"等依赖耗时"怎么分

**结论：同一组内的行是"并发导入 + 并发执行"的**，只被三件事串行化：ESM 模块图（同一模块只能被求值一次）、`inject` 依赖就绪顺序、以及 CPU。

证据：

1. 代码层：`EntryGroup.update()` 对一组内所有 id 做 `Promise.all(...)`（`group.ts:95`），每个 `create()` 同步走到 `await import(...)`（`entry.ts:266`），即**所有导入在同一个 tick 内发起**。
2. 运行层（实测，统一以 `timeOrigin` 为 0）：145 个产生过 fiber 的行中
   - **同时处于 LOADING 的最大并发 = 28**；
   - **已挂载但尚未开跑（等依赖）的最大并发 = 52**；
   - 行挂载时间跨度 **3083.8 → 4427.6ms**，行结束时间跨度 **3173.0 → 8174.8ms**，明显重叠而非串行。
3. 嵌套组会分层：`cordis:group` / `cordis:include` 的子行在组插件激活后才创建（`group.ts:123-126`），所以它们的导入晚于根层行——这是"第二批并发"。

**两个耗时量的定义（也就是仪表盘里两根条形的来源）**

```
mountAt ──(A)──▶ applyStartAt ──(B)──▶ applyEndAt
   ↑ fiber 创建      ↑ 依赖就绪           ↑ 回调完成/抛错
(A) waitMs  = applyStartAt - mountAt      ← "等依赖耗时"（PENDING 停留）
(B) ownMs   = applyEndAt  - applyStartAt  ← "自身耗时"（apply 同步段 + 返回的 Promise）
totalMs     = applyEndAt  - mountAt
```

- 这两段都能**从事件精确得到**，无需插桩被测插件。
- 失败行：`applyEndAt` 取 LOADING→FAILED 的时刻，`status = failed`，并记录 `errorSummary`（取 `fiber._error` 的 `name: message`，截断 200 字符；这是运行时私有字段，读不到就记 `unknown`）。
- `inactive`（永远 PENDING）：`applyEndAt = null`，`status = inactive`，`waitMs = ready - mountAt`（"一直在等"）。
- `disabled`：`entry.disabled === true`，无 fiber，`status = disabled`，记录里只留 `{id, name, status}` 三个字段（评审 ④的瘦身）。
- **未观测窗口**（评审 ⑥的口径修正）：`blindWindowMs = ourMount − loaderStart`（实测 3083.8 − 498.7 = **2585.1ms**）。它表示"本插件睁眼之前，加载器已经忙碌了多久"，**不是**"某个包的 import 耗时"；导入/编译时间不可分离，因此不做单行归属。观测覆盖用 `observedFrom = ourMount`、`observedTo = max(applyEnd)` 表达（实测 8174.8ms，占就绪窗口 99.95%）。

**关键路径**（纯函数，可单测；评审修订 ③）：
1. 建依赖边：provider→consumer。用已解析的服务实例反查（`ctx.reflect.store` 的 symbol 键，`impl.name` + `impl.ctx.fiber.entry.id`，`dsh-app-boot/src/startup-diagnostics.ts:82-99` 就是这么做的），比读 `inject` 声明更真（声明可能被 intercept 改写）。
2. 给每个行算 `earliestStart = max(依赖行的 applyEndAt, mountAt)`，`slack = applyStartAt - earliestStart`。
3. 从"最后结束的行"出发回溯，**只沿已解析的 provider 边**（且 `slack ≈ 0`，即该 provider 的结束确实压住了下一行的开始）。**没有依赖边就以该行为链的起点，停止回溯** —— 不做"结束时间 ≤ 本行 start 的最大者"这种纯时间回溯，避免把"恰好先结束的无关行"造成假因果。
4. 链上节点 `critical: true`；链中出现 `precision !== 'exact'` 的节点时，整条链标 `estimated: true`，UI 把这一段画成虚线并加"估算"角标。

---

## 4. 问题四：desktop / web / headless / acp 各自的"启动完成"

四者共享**同一个 launcher 骨架**（`dsh/src/profile-boot.ts:281` `runProfile` → `boot()` → `appReady.commit()`），差异只在"谁在何时算可用"。

| profile | bundles（本机） | "启动完成"以什么为准 | 我们记录什么 | 可靠性 |
|---|---|---|---|---|
| **web** | `dsh-base` + `dsh-web-app` | ① `loader.await()` 完成 → `auditStartupEntries` → `appReady.commit()`；② `dsh-web-app` 在 `loader.await()` 之后 `announceReady()`，emit `webserver/entry-url` 并打印/打开 URL（`dsh-web-app/src/index.ts:235-259`） | `phases.ready = appReady`；`phases.interfaceReady = 首次收到客户端 ping`（可选） | exact |
| **desktop** | 上述 + `dsh-desktop-host` + 20 个桌面/实验 bundle | 同 web（desktop-host 就是 `runCli`，`dsh-desktop-host/lib/cli.js:2`）；窗口显示/首帧在 Electron 侧，插件不可见 | `phases.ready = appReady`；`interfaceReady = 客户端 ping`（桌面窗口首帧 ≈ 页面首次 ping） | ready exact；界面 exact-on-ping |
| **headless** | `dsh-base` + `dsh-headless` | 一次性任务模式：`appReady` 后树已可用；`dsh-headless/src/startup.ts:100` 的行在 `apply` 里解析命令行并开跑（`appReady` 不阻塞它） | `phases.ready = appReady`；额外记 `mode: 'headless'` | exact |
| **acp** | `dsh-base` + `dsh-acp-app` | `dsh-acp-app` 解析成功后 `provide('acpAppStartup')`（`dsh-acp-app/src/index.ts:45`），ACP 桥等它就绪才占用 stdio；真正的"对客户端可用"是 ACP `initialize` 握手返回 | `phases.ready = appReady`；`interfaceReady` 不可观测 → `null`，标 `estimated` | ready exact；界面不可观测 |

**统一口径**（写进数据模型）：`startedAt = performance.timeOrigin`（进程启动）；`readyAt = appReady 回调`（服务可用）；`interfaceReadyAt = 客户端首次到达`（仅 web/desktop，可选）。
若 profile 不由 launcher 启动（`appReady` 缺失），退化为 `loader.await()` 完成时刻，并标 `estimated`。

---

## 5. 问题五：dsh-context 的宿主 ↔ 客户端通道，以及我们的照搬方案

### 5.1 dsh-context 的做法（两个独立机制，只用一个）

| 机制 | 在哪 | 干什么 | 是否用于业务数据 |
|---|---|---|---|
| **`connection.fetch.register`（精确 Fetch 路由）** | 宿主 `src/host/connection.ts:22`、`src/host/postRoute.ts:61` | 在共享 `/api` 通道上注册 `POST /api/dsh-context/<name>`，处理函数收 `Request` 返回 `Response` | **是**。`snapshot/detail/delta/facts/history/...` 全部走这里 |
| `dsh-api-remotes` | 宿主 `@deepseek-ai/dsh-api-remotes/src/index.ts:41` | 把**核心允许列表**里的一批 Cordis 事件（`session/*`、`tools/*`…）转发到浏览器 | 否。它不提供插件自有请求/响应 |

客户端侧就是**相对 URL 的 `fetch`**（`src/client/route.ts:24` `postJson`），不改写协议、不引入 RPC 框架：

```js
fetch('/api/dsh-context/snapshot', { method:'POST', headers:{'content-type':'application/json'}, body:'{}' })
// → { ok: true, value, revision } | { ok:false, error:{code,message} }
```

宿主注册形态（`postRoute.ts:61-71`）：

```js
ctx.inject(deps, (c) => {
  const connection = c.get('connection')          // @deepseek-ai/dsh-client-connection
  return c.effect(() => connection.fetch.register({
    path: '/api/dsh-context/snapshot', methods: ['POST'], requestBody: 'buffered', fetch,
  }), 'dsh-context: snapshot route')
})
```

接口契约：`ConnectionFetchRoute`（`@deepseek-ai/dsh-client-connection/src/rpc.ts:146-173`）要求 `path` 是 `/api` 下的绝对路径、`methods` 非空、`requestBody` 为 `'buffered' | 'streaming'`、`fetch(request) => Promise<Response>`；注册返回**异步 disposer**；同一路径重复注册会抛错（`rpc-host.ts:181`）；只有 owner peer 能访问精确路由（`rpc-host.ts:157`）。

界面挂载（照抄 `src/client/insightPage.ts:22-31`）：

```js
ctx.slots.inject('main', () => ctx.slots.register({ name:'main', key:'dsh-context', locale: NS }, Page))
ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
  { name:'sidebar.panellist', id:'dsh-context', order:20, label: () => t('ov.title'), locale: NS }, Icon))
```

其它被它用到的插槽形态：`plugins.bundle.config`（`{ key: NS, inject: cardFace }`，`src/client/index.ts:184`）、`sidebar.right.pane.tab` + `.title`（`src/client/sidebar.ts:38-45`）。

插槽契约（`dsh-cordis-client-runner/src/client/slot-catalog.ts`）：

| 插槽 | kind/scope | 必填 | owner props | 备注 |
|---|---|---|---|---|
| `main`（:4204） | keyed / root | `key` | 无 | key 与 `sidebar.panellist` 的 `id` 对应；保留 key `conversation` |
| `sidebar.panellist`（:6537） | list / root | `id` | `{ size: number, active: boolean }` | `order`、`label`（可为 thunk）、`locale` |
| `plugins.bundle.config`（:4401） | keyed / root | `key`（= 包名） | `{ view: 'summary' \| 'page', form? }` | 渲染在包详情页描述与行之间 |
| `sidebar.right.pane.tab`（:6716） | keyed / session | `key` | — | 配 `.title` 兄弟插槽 |

### 5.2 我们的照搬方案

- **数据通道**：`connection.fetch.register` 三条 `POST` 路由（列表 / 详情 / 插件历史 + 一个 `client-ready` 回执）。不引入 RPC 框架，不上 `dsh-api-remotes`（它不承载插件私有数据）。
- **客户端**：`fetch` + `AbortController`，统一 `{ ok, value }` 信封，失败态有独立 UI 分支。
- **触发刷新**：客户端拿到列表后不轮询；仅在"打开仪表盘 / 切换启动记录 / 点击刷新"时拉取（启动数据是**只增不改**的历史，无需订阅）。
- **`dsh.client.inject`**：只声明 `@deepseek-ai/dsh-client-connection`、`@deepseek-ai/dsh-client-locale`（+ `@deepseek-ai/dsh-client-ui-sidebar-right` 供右栏 tab），`platform: 'web'`。
- **构建**：`tsdown` 产出 `lib/client.js`，必须是**闭包工厂**形态（宿主 `module loader` 的表格式）；配方直接对齐 dsh-context 的 `tsdown.config.ts:240-310`：
  ```
  format: 'cjs', platform: 'browser',
  banner:  window.__ModuleLoader__.load({ id: "<pkg>", factory: (require) => {
  intro:   var module = { exports: {} }; var exports = module.exports;
  footer:  return module.exports; } });
  neverBundle: ['react','react/jsx-runtime','react-dom','@deepseek-ai/dsh-client-ui-primitives']
  ```
  React 不打进包，用宿主提供的那份（原样 `require('react')`）。
- **样式**：不引入 Tailwind/lightningcss，直接把一串 CSS 写成 TS 字符串，在 `apply` 里用 `ctx.effect` 注入 `<style data-plugin="dsh-boot-meter">`，卸载即移除（等价于 dsh-context 的 `styleInjectionModule`，但零构建插件）。只用 `--dsw-*` / `--ds-*` 设计变量，深浅色自动适配。

---

## 6. 由此确定的实现方案（进入第 1 步的依据）

### 6.1 宿主侧（`lib/index.js` + `lib/*.js`，纯 JS）

- **不注册工具、不动 prompt、不动上下文、零模型可见影响**：只在 `apply` 里挂监听，`appReady` 后落盘。
- 采集器（`lib/collect.js`，纯函数 + 薄壳）：
  - 模块顶层记 `BASE = { timeOrigin: performance.timeOrigin, hr0: process.hrtime.bigint(), moduleAt: performance.now() }`；
  - `apply` 内：快照 `entries`（含每行的 `state/uid/inject`）→ 注册 `internal/plugin` / `internal/status`（按 `fiber === entry.fiber` 去重）→ 挂 `appReady.onReady` → 兜底 `loader.await()` → 超时兜底（30s）；
  - 行登记表 `Map<entryId, Row>` 在 `apply` 时刻就按快照预建：`ACTIVE/FAILED` 直接标 `estimated`，`LOADING` 标 `partial` 并**继续等它的 LOADING→ACTIVE/FAILED**，`PENDING` 标 `partial` 并等 PENDING→LOADING；
  - `finalize()`：一次性，先 `off` 掉监听（不留常驻开销），再组装记录。
- **纯函数（可单测）**：
  - `lib/timeline.js`：`nowRel()`、`toRow()`、`phaseOf()`；
  - `lib/critical-path.js`：`buildEdges()` / `earliestStarts()` / `criticalChain()` / `slackOf()`；
  - `lib/summary.js`：`median()`、`p90()`、`regression()`（`slowThresholdMs` / `regressionRatio`）、`kpis()`；
  - `lib/record.js`：`normalizeBootRecord()`、`precisionOf()`、`formatErrorSummary()`；
  - `lib/store.js`：`appendRecord()`、`rotate()`（异步、启动后延迟执行、按 `keep` 截断）、`readAll()`。
- **存储（评审修订 ④）**：
  - 路径 `dshHomePath('state','boot-meter','boots-<profile>.jsonl')` → `~/.dsh/state/boot-meter/boots-desktop.jsonl`；profile 名取自 `ctx.get('profileContext')?.name`，取不到用 `unknown`。**按 profile 分文件**，desktop 与 web 两个进程不会互相裁剪对方的保留条数。
  - 一行一条 JSON；`keep` 默认 50；写盘一律在 `appReady` **之后**（`setImmediate` → `fs.promises.appendFile`），启动路径上零 I/O。
  - 轮转：`write tmp → rename`。Windows 上目标已存在时 `rename` 会 `EPERM/EEXIST`，按序容错：先 `rename` 旧文件到 `.bak`（失败则 `unlink` 后重试一次），仍失败就**放弃本次轮转但保留已追加的行**，记录 `rotated:false`；任何轮转失败都不抛给宿主。
  - 写完把解析结果放进模块内 `Map<profile, {records, mtimeMs, size}>` 内存缓存，`/list` 默认读缓存；只有 `mtimeMs/size` 变化（另一个进程写过）才 `readAll()` 重新解析。**每次请求都读盘是不必要的**。
- **配置（评审修订 ⑥-①：不用 Schemastery）**：实测 `@deepseek-ai/schemastery` **既不在 profile 的 `node_modules` 里**（`~/.dsh/profiles/desktop/node_modules/@deepseek-ai/` 为空目录），**也不被 `@deepseek-ai/cordis` 依赖**（`cordis/package.json` 只有 `@standard-schema/spec` + `cosmokit`）。要用它就必须自带依赖，并让本插件在启动路径上多求值一个 ESM 模块 —— 与"零第三方依赖、自身开销 < 5ms"直接冲突。因此对齐 `dsh-step-meter`：**不导出 `Config`**，改用纯 JS `normalizeConfig()`（`keep` 1–500 默认 50、`slowThresholdMs` 0–60000 默认 300、`regressionRatio` 1–10 默认 1.5，非法值回落默认并写进 `configWarnings`）。
- **远程接口**：`POST /api/dsh-boot-meter/list`、`/detail`、`/plugin`、`/client-ready`。
- **自身开销**：`overheadMs` = 本插件 `apply` 同步段 + 每个事件回调的计时累加（`performance.now()` 前后差），目标 < 5ms；"组装记录 + 落盘"发生在 `appReady` 之后，单独记 `finalizeMs`，**不计入**启动开销但同样如实写进记录。

### 6.2 客户端（`client/`，React + TSX）

- 挂载：`sidebar.panellist`（图标）+ `main`（整页仪表盘）+ `plugins.bundle.config`（迷你卡）+ 可选 `sidebar.right.pane.tab`。
- 页面结构：KPI 行 → 启动瀑布（手写 SVG，双色条 + 关键路径高亮 + hover tooltip + 点击开侧栏）→ Top 10 排行（自身/总耗时切换）→ 趋势（折线 + 堆叠面积）→ 详情侧栏 → 工具栏（选启动 / 导出 JSON / 复制 Markdown）。
- 瀑布图里 `precision !== 'exact'` 的行用斜纹/半透明；`partial` 行在"仅一端精确"的那一截加虚线边。
- 文案：`locale/zh.json`、`locale/en.json` 里同时放 `meta`（宿主侧插件页需要）和 `client` 字典（客户端构建时 `import` 进来，保证"文案只有一处来源"）。
- 空/加载/错误三态各自有独立引导。
- **`interfaceReadyAt` 补写（评审修订 ⑤，append-only）**：`appReady` 之后**绝不重写整条记录**。客户端首次 `POST /api/dsh-boot-meter/client-ready {bootId}` 时，宿主追加一行 patch：
  `{"kind":"patch","bootId":"…","interfaceReadyAt":<宿主收包时刻>,"surface":"web"}`
  `readAll()` 逐行合并：同 `bootId` 的后置 patch 覆盖/补充字段；轮转时先把 patch 折叠进主记录行，再按 `keep` 截断。这样即使补写与轮转并发，也不会出现"半截文件"。
- **界面跳转（评审修订 ⑥-②）**：`ctx.layout.selectPanel(id)` 是**公开的跨插件 API**（`@deepseek-ai/dsh-client-ui-layout/src/client/service.ts:28-78`，文档注释写作 "the cross-plugin panel-action face behind ctx.layout"），但**先校验 main key 已注册，未注册会抛错**（`service.ts:72-75`）。因此："打开仪表盘" = `ctx.layout.selectPanel('dsh-boot-meter')`（我们自己的 `main` key）；"去插件页面停用" = `ctx.layout.selectPanel('plugins')`（`plugins` 是 sidebar 的固定面板 id）。两处都 `try/catch`，失败时降级成文案引导（"请在左侧栏打开『插件』页面，找到 dsh-boot-meter 后停用"），绝不抛给用户。

### 6.3 验收自检点（提前定好）

1. 单测：关键路径（并发/依赖/无依赖/含估算节点）、自身 vs 等依赖拆分、**LOADING 接管**与三档 `precision`、median/p90/regression、JSONL 轮转（含 Windows rename 失败降级）、patch 行合并、`normalizeConfig` 边界、disabled 行瘦身。
2. `npm run build` 产出 `lib/client.js`，且首行是 `window.__ModuleLoader__.load({ id: "dsh-boot-meter", ...`。
3. `file:` 安装到 `desktop`、`web` 两个 profile，重启 3 次 → 3 条真实记录，`precision` 标注与本节规则一致。
4. 停用/启用差值 < 5ms 的测量方法：同一 profile 连续冷启动各 3 次，看 `phases.ready - phases.processStart` 的中位数差；同时报告本插件 `overheadMs`。

---

## 7. 风险与未解问题（会写进 DETAIL.md 的"限制"）

| 风险 | 影响 | 处理 |
|---|---|---|
| 先于本插件挂载的行（实测 59/235） | 56 行只能估算，2 行部分精确 | 三档 `precision` + 区间上下界；README 说明"把 bundle 放到 bundles 列表最前可提高精确覆盖" |
| 模块导入耗时不可分离 | 不能声称"某个包 import 花了多久" | 只给 `blindWindowMs`（本插件睁眼前的窗口）与观测覆盖，不摊派 |
| 客户端时钟与宿主时钟不同源 | 不能直接拿浏览器 `performance.now()` 对齐宿主 | `interfaceReadyAt` 用**宿主收包时刻**，并注明含网络/渲染延迟 |
| 多进程写同一文件（同 profile 多开） | 行可能交错 | 按 profile 分文件后概率很低；单行 < 4KB，append 原子性够用；`/list` 用 `mtime/size` 检测外部写 |
| Windows `rename` 被占用（杀软/索引器） | 轮转失败 | 三级容错（`.bak` → `unlink` 重试 → 放弃轮转保留追加），失败只记标记不抛错 |
| ACP profile 无界面信号 | `interfaceReadyAt` 不可得 | 留 `null`，UI 显示"—" |
| 私有字段依赖（`fiber._runner`、`fiber._error`、`entry._initTask`） | 未来 DSH 改内部结构会失效 | 每个读取都 `try/catch` + 可选链；读不到就降级，不抛错 |
| 无 `Config` schema | 插件管理页不会自动生成配置表单 | 配置写在 README/DETAIL；迷你卡只做只读摘要，不假装可编辑 |
| 探针实测的 `rea-mcp` 4.49s | 可能与冷启动/首次下载有关 | 报告里如实标注"单次冷启动样本，非基准" |

---

## 8. 评审后修订记录（六点 → 落点）

| # | 修订 | 落在哪 | 编码时的落地 |
|---|---|---|---|
| ① | **统一时间零点**：全部相对时间戳以 `performance.timeOrigin` 为 0 | §2.1 表、§3 实测、附录 A | 采集器只存 `relMs = now() - timeOrigin`；绝对时间仅在展示层折算 |
| ② | **补齐 LOADING 中途接管**：不得把"早于我"一律当已结束 | §2.2 P2 三态表、附录 A 接管样本 | `apply` 快照按 `fiber.state` 分三路；`LOADING` 行继续听状态迁移，`applyEndAt` 精确、`applyStartAt` 给区间 |
| ③ | **关键路径不做纯时间回溯**：无依赖边时以自身为起点 | §3 关键路径步骤 3 | `criticalChain()` 只走解析出的 provider 边；链含估算节点 → `estimated: true` |
| ④ | **存储按 profile 分文件 + 瘦身 + 内存缓存 + rename 容错** | §6.1 存储块、§7 | `boots-<profile>.jsonl`；disabled 行只留 `{id,name,status}`；`/list` 走内存缓存 + `mtime/size` 校验；轮转三级容错 |
| ⑤ | **`interfaceReadyAt` 用追加 patch 行，不重写整文件** | §6.2 补写块 | `{"kind":"patch","bootId",…}`；`readAll()` 合并；轮转时折叠 |
| ⑥ | **确认两处细节 + 盲区口径** | §6.1 配置块、§6.2 跳转块、§3 盲区 | ① Schemastery 不可解析、cordis 也不依赖它 → **弃用**，改纯 JS 归一；② `ctx.layout.selectPanel()` 是公开 API 但未注册会抛错 → `try/catch` + 文案降级；③ `loaderBusyMs` 改名 `blindWindowMs`，如实写成"本插件睁眼前的窗口" |

---

## 9. 第 1 步实现后的实测结果（对上面方案的验证）

| 项目 | 结果 |
|---|---|
| 单测 | `node --test test/*.test.js` → **53 项全通过**（行状态机、LOADING 接管、关键路径、精度、汇总、存储轮转、patch 合并、资源校验、以及宿主入口的三条桩测试） |
| 构建 | `npm run build` → `lib/client.js` **53.8 KB**（gzip 14.6 KB），首行为 `window.__ModuleLoader__.load({ id: "dsh-boot-meter", …` |
| 真实启动 | web profile 连续 11 次，每次 **281 行**：`ok 251 / failed 0 / inactive 0 / disabled 30`，精度 `exact 192 / partial 3 / estimated 56` |
| 启动路径开销 | **1.8–4.2 ms**（优化前 10.7 ms，见下） |
| 记录组装 | `finalizeMs` 60–80 ms，全部发生在就绪之后 |

### 9.1 实现中发现并修掉的两个真实缺陷

1. **行身份判断用错**：最初用 `fiber !== entry.fiber` 过滤"子插件"与重复行。但 `entry.fiber` 在 `internal/plugin` 与第一次 `internal/status` 派发时**尚未赋值**，导致所有实时监听被静默跳过——第一条真实记录因此出现 `failed 88 / inactive 30 / exact 1`。改为 Loader 自己的判据（本行的根 fiber 以 `entry.ctx` 为 parent，子插件的 parent 是 `entry.fiber.ctx`），修复后同一 profile 的记录变成 `exact 192 / partial 3 / estimated 56`，零 failed。
2. **重组被当成启动**：把插件装进已经在运行的 Desktop 进程（profile 重组）时，`appReady.onReady` 会**同步**回调，于是写出了一条 `totalMs = 3,690,141`（61 分钟）的"启动"记录。现在：同步回调 = 迟到挂载，不写记录，只注册路由；用 `set_plugin` 强制重组验证过——文件不再增长。

### 9.2 开销从 10.7 ms 降到 1.8–4.2 ms

- 采样发现 281 行 × 3 次迁移 ≈ 850 次回调，每次原来走 `measure()` 包装 + 3 层辅助函数；
- 改为**单个直线型热路径处理器**：先做廉价排除（无 entry / 子插件 / 未知行 / 无关状态），再取两次时钟，内联写入字段；`delete` 改赋 `undefined` 以免破坏对象形状；
- 结果：`overheadMs` 从 10.7 → 3.2（中位），最近 11 次 1.8–4.2 ms。

### 9.3 启用/停用的墙钟对比：噪声淹没了信号

用探针插件在 7 组"停用 / 启用"配对启动中记录就绪时刻：

```
without 6440.9, 10094.5, 7579.8, 9943.3, 10078.6, … median 9943.3
with    7680.8, 10078.6, 10017.5, 9805.5, …            median 10017.5
delta   +74.2 ms（单次启动本身在 6.4–10.1 s 之间波动）
```

`tModule`（探针模块被求值时刻）中位数差 +69 ms，也不归因于本插件——它反映的是"队列里多了 3 个模块"造成的位次移动，而不是可分离的成本。
结论如实写进文档：**墙钟法分辨不出毫秒级差异**；本插件改为报告自己插桩的 `overheadMs`（1.8–4.2 ms），并说明模块图只有 3 个小文件、与其余约 280 个 entry 并发导入。

### 9.4 其它已验证行为

- 侧边栏「启动分析」入口、整页仪表盘、插件页卡片三处挂载在 `dsh --profile web` 的真实页面上均正常渲染（截图见 `docs/screenshots/`）。
- `interfaceReadyAt` 的追加 patch 行生效：页面首次加载后，`/list` 返回的记录里 `phases.interfaceReadyAt` 被补上；超过 60 s 才打开的页面不在 KPI 里显示该值。
- `dsh --profile web` 与 Desktop 分别写入 `boots-web.jsonl` / `boots-desktop.jsonl`，互不裁剪。

---

## 附录 A：本次真实启动的观测样本（web profile）

全部相对 `timeOrigin`（进程启动 = 0），单位 ms：

```
entries 总数              235（其中 90 行从未产生 fiber：disabled / 配置未过）
产生过 fiber 的行          145
本插件 fiber uid           63（59 行先于本插件出现 fiber）
同时 LOADING 峰值           28
同时"已挂载待依赖"峰值       52
挂载时间跨度               3083.8 → 4427.6
结束时间跨度               3173.0 → 8174.8
自身耗时 p50               78.9（n=144）
自身耗时最大               rea-mcp 4489.6，其次 hmr 1083.8
盲区窗口（loaderStart→本插件 mount） 2585.1
观测覆盖                   3083.8 → 8174.8（占就绪窗口 99.95%）
loader.await() 完成        8175.9
appReady                  8178.5
```

接管样本（评审修订 ② 的现实依据）：

```
apply 时 LOADING：include（uid 4）      → applyEnd 精确 3813.7，applyStart 仅区间
apply 时 PENDING：timeout-policy（62）  → 3638.7 → 3683.8 两端精确
apply 时 PENDING：deliverable-file-references（32） → 3613.6 → 3638.0 两端精确
apply 时 ACTIVE：56 行                → 只能两侧估算
```

## 附录 B：本文引用的源码索引（相对 `resources/app.asar/dsh/node_modules/@deepseek-ai/`）

- `cordis/src/fiber.ts` — 状态机、`internal/plugin`/`internal/status`、`await()`
- `cordis/src/events.ts` — 事件声明与派发/过滤
- `cordis/src/context.ts` — 共享 `events` 实例、`extend/isolate/intercept`
- `cordis-plugin-loader/src/index.ts` — Loader、`envData.startTime`、`internal/plugin` 监听、事件声明
- `cordis-plugin-loader/src/config/entry.ts` — `Entry.init/_init`（import → patch → plugin）
- `cordis-plugin-loader/src/config/group.ts` — `Promise.all` 并发创建
- `cordis-plugin-loader/src/config/tree.ts` — `getTasks/await/import`
- `dsh-app-boot/src/index.ts` — `boot()`、`loader.await()`、`auditStartupEntries`
- `dsh-app-boot/src/startup-diagnostics.ts` — 反查服务提供者/消费者的官方写法
- `dsh/src/profile-boot.ts` — `runProfile`、`appReady.commit()`
- `dsh-cmdline/src/index.ts` — `AppReady` / `cmdlineArgs` / `appExit` 契约
- `dsh-web-app/src/index.ts` — `announceReady` 与 `webserver/entry-url`
- `dsh-acp-app/src/index.ts`、`dsh-headless/src/startup.ts` — 另外两个 profile 的就绪路径
- `dsh-home-paths/src/index.ts` — `resolveDshHome`、`dshPath(category, …)`
- `dsh-client-connection/src/rpc.ts` — `ConnectionFetchRoute`、`register`
- `dsh-client-modules/src/client/manifest.ts` — `dsh.client` 字段语义
- `dsh-cordis-client-runner/src/client/slot-catalog.ts` — 插槽契约表
- `dsh-client-ui-layout/src/client/service.ts` — `ctx.layout.selectPanel()` 公开契约（未注册的 main key 会抛错）
- `dsh-context`（GitHub HEAD）：`src/host/connection.ts`、`src/host/postRoute.ts`、`src/client/route.ts`、`src/client/insightPage.ts`、`src/client/sidebar.ts`、`tsdown.config.ts`
