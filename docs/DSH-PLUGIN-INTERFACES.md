# 清华校园的 DSH 插件接口速查

[首页](../README.md) · [工具参数与示例](INTEGRATION.md) · [查询范围](CAMPUS-COVERAGE.md) · [维护与回归](MAINTENANCE.md)

适用于清华校园 `0.5.0` 和 DSH `0.2.2-rc.5`、`0.3.0-rc.2`、`0.3.0-rc.3` 的 Web Profile。Node.js 要求见[安装说明](../README.md#从源码安装)。本页便于从用户操作定位源码。输入、输出及错误处理的完整说明见[集成文档](INTEGRATION.md)。

## 从一次操作定位代码

| 用户需求 | 对话入口 | 面板入口 | 负责模块 |
| --- | --- | --- | --- |
| 查课、查场馆、查预约和评分 | `one_thu_search` | `query` | `board.ts`、`courses.ts`、`ratings.ts`、`reservations.ts` |
| 查七日日程、校园生活和周历 | `one_thu_campus` 的相应 `topic` | `campus` | `campus.ts`、`school.ts`、`academic-calendar.ts` |
| 汇总一天的日程、座位和体育 | `one_thu_campus plan` | 仅对话 | `read-tools.ts` |
| 读取某项业务数据 | `one_thu_campus records` | `records` | `records.ts`、`record-types.ts`、`record-panel.tsx` |
| 找办事入口 | `one_thu_campus services` | 本地检索或 `directory` | `directory.ts`、`directory-host.ts`、`directory-panel.tsx` |
| 打开选定的办事入口 | `one_thu_action guide` | 本人点击链接后调用 `visit` | `directory-host.ts`、`application-menu.ts` |
| 提交、取消、改志愿或删除 | `one_thu_action` | `preview` 后 `confirm` 或 `discard` | `index.ts`、`board.ts`、`courses.ts`、`venues.ts` |

表中的 `records`、`services`、`plan` 是 `topic` 值，`guide` 是 `operation` 值。实际注册的对话工具只有三个。学生查询时无需提供网址、选择器、票据或登录信息。

## 清单与启动

| 文件 | 当前约定 |
| --- | --- |
| [package.json](../package.json) | 包名 `dsh-one-thu`，清单版本 1。Host 入口 `dist/index.js`、Web 入口 `dist/client.js`，声明客户端依赖、语言和图标资源 |
| [cordis.patch.yml](../cordis.patch.yml) | 插入 `id: one-thu`，包名为 `dsh-one-thu`，默认配置为空对象 |
| [dsh-plugin.naming.json](../dsh-plugin.naming.json) | 声明插件标识、三个工具名和一个精确路由。无自定义斜杠命令 |
| [scripts/build.mjs](../scripts/build.mjs) | Host 使用 ESM，运行依赖由包管理器提供。Web 入口由宿主模块加载器加载，构建脚本以包名生成加载器调用，React 从宿主获取 |
| [src/index.ts](../src/index.ts) | Host 注入 `connection`、`tools`、`approval`。入口 `apply` 校验配置并创建共享的校园浏览器、查询和操作服务 |
| [src/client.tsx](../src/client.tsx) | 客户端注入 `slots`、`locale`。注册侧栏、主面板和工具调用视图 |

Host 配置只接受 `browser` 和 `queryTimeoutMs`。默认 `auto` 依次尝试 Chrome、Edge 和可用的 Chromium。默认超时为 90000 毫秒，允许范围为 5000 至 300000 毫秒，单个页面或公开来源还有各自的上限。

## 对话与面板

1. Host 通过 `ctx.tools.register` 注册三个工具。DSH 看到的输入结构经过精简，实际调用还会按动作严格校验。对话收到一个文本块，内容是 JSON 对象。先看 `status`，失败时同时检查宿主错误标记和 `kind`。
2. Web 客户端在 `sidebar.panellist` 注册 `one-thu`，排序值为 15。在 `main` 挂载同名面板。在 `tool.call.toolview` 以三个工具名分别注册同一个折叠视图。展开结果无需重新查询。
3. 面板请求走所有者权限下的 `POST /api/plugins/one-thu/request`，由 `ctx.connection.fetch.register` 注册。请求使用 JSON，带 `x-one-thu: panel`。权限由宿主执行。面板读取直接响应对象，异常看 HTTP 400 的 `error` 和 `kind`。完整方法表见[面板通道](INTEGRATION.md#面板通道)。
4. `diagnostics` 最多给出最近 24 次读取的脱敏记录。耗时只覆盖插件计时范围。模型生成与其他工具等待需要在宿主一侧另行核对。

### 新增一项直接查询

先确认是找入口还是读取数据。找入口维护目录和别名。读取数据时在 [record-types.ts](../src/record-types.ts) 注册名称，按来源接入以下路径。

- 业务接口或独立解析器由 [records.ts](../src/records.ts) 分派，输出统一的列、行、来源、范围提示和缺失来源。
- 门户业务按 [service-rules.ts](../src/service-rules.ts) 的字段组合和只读标签判断，由 [record-pages.ts](../src/record-pages.ts) 读取当前可见列表。仅有表头、显示申请表或验证页时不能推断零记录。
- 独立公开来源使用 [public-records.ts](../src/public-records.ts)。双来源项目默认读取公开页，显式传 `sync:true` 时查校内列表。两种范围分开标注，避免拿公开排班回答个人预约。
- 同步 [使用指南](GUIDE.md#直接查询)、[查询目录](CAMPUS-COVERAGE.md#按类别查事项)、[Chrome 回归](../tests/service-reads.test.mjs)和 [INFO 回归](../tests/info.test.mjs)。新增只读事项不授予写入能力。

## 审批、会话与清理

- 对话操作要求当前 `agent`、`callId` 和有效目标引用。Host 核对请求后调用 `ctx.approval.request`。只有 `allowed-once` 会继续。回复“同意”、补一个确认字段或复用历史审批都不能替代本次批准。
- 常规面板操作先预览。确认只提交一次性 `ticket`，服务器按预览内容复核。办事导航的链接由本人点击时直接打开，要求助手代开则需单次审批。体育普通场次定位和打开座位图以校方页面交接为止。
- [portal.ts](../src/portal.ts) 使用 Playwright 驱动专用浏览器。[browser-profile.ts](../src/browser-profile.ts) 负责保留登录和独占。校内认证在学校页面完成。有效期由校方决定。前后台切换只在内存接续允许站点的会话 Cookie。
- 面板勾选保留登录后调用 `remember`，`autoLogin` 默认开启且只对保留资料生效。面板初次打开时可调用 `warmup` 预热门户，普通状态查询不启动浏览器。`chooseAccount` 仅在面板主动点击后等待本人选用浏览器保存的账号。转入后台用 `background`，确认退出用 `close`。卸载或重启宿主会保留两项登录设置，确认退出会清理专用资料。`loginPaused` 为真时面板跳过预热，用户确认后才调用 `resumeLogin` 解除暂停，继续沿用原有授权。两者都不会撤回已送达校方的业务。
- Windows 宿主可通过仅面板可用的 `windowsLogin` 单独授权本机普通凭据。它默认关闭，要求已保留登录并开启自动登录。对话工具不能更改该项。接口不接收目标名、账号或密码。详见[登录配置](GUIDE.md#windows-本机凭据)。
- 切换身份会使现有引用和确认单失效。对话与面板的操作目标分开管理。模型回复、历史页面或缓存的余量均不能代替提交前的重新核实。

## 升级时怎样核对

先检查本项目清单和锁文件，再在目标宿主安装目录查看 `dsh-doc/references/host-plugin.md` 与 `ui-plugin.md`。若开发环境提供 `cordis_inspect_query`，可按需核对 Host 的 `Service.listService`、`Tool.listTools` 和客户端的 `Slots.listSubTree`。优先按单个服务或插槽查，避免把整棵插槽树传入对话。可用的宿主接口多于本插件实际注入的服务。

按[维护手册](MAINTENANCE.md#本地复现)运行构建、隔离面板和对话验证。遇到工具调用样式不同，先核对当前构建是否同时加载了三个 `tool.call.toolview` 注册，再检查文本是否能解析、失败标志和折叠行。遇到门户已连接但业务不可用，先看具体站点的验证提示。

## 仓库中的专项记录

| 需要查什么 | 资料 |
| --- | --- |
| 校园需求与参考项目差距 | [功能对照](REFERENCE-AUDIT.md) · [校内实测](CAMPUS-COVERAGE.md) |
| 用户录屏与复测路径 | [录屏复测](RECORDING-REVIEW.md) |
| 体育查询耗时与模型文本 | [场馆性能](VENUE-PERFORMANCE.md) |
| 三轮审计的各期证据 | [早期优化](OPTIMIZATION.md) · [变量名称与会话](OPTIMIZATION-ENGLISH-SESSION.md) · [12 月 16 日优化](OPTIMIZATION-2026-12-16.md) |
