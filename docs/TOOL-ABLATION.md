# 工具描述与参数纠错消融实验

本机基线为 `f6203b0`。本轮保留三个入口、原有描述、业务词和审批规则。改动集中在 DSH 接受的 schema 和工具报错。没有新增工具用法 skill。

**能支持的结论**是当前样本中，删减常驻描述会损害多来源查询。针对错误补充提示后，12 次模拟纠错中原样重复错参从 3 次降至 0 次。首轮准确率没有提高，仍有漏查。以下均为本机 Qwen 提案实验。隔离 DSH 测试另外验证插件装载和模拟交互，未采集生产 DeepSeek 的调用准确率。

## 实验设计

- 本机 Ollama，`qwen3.5:4b`（`d8b0f5e9760c`），关闭思考，温度 0，seed 42，上下文 6144，最多生成 220 个 token。模拟北京日期固定为 2026-12-19。每题新上下文，每个顺序一次。两种顺序共同衡量顺序敏感性，不能视作独立重复抽样。
- 固定三个干扰工具，依次为提问、定时任务列表、网页搜索。校园工具正序为 action、campus、search，反序只翻转这三项。下表斜线左右分别为正、反序。输入 token 是 Ollama 逐题返回的首轮 `prompt_eval_count` 均值取整，含提示词、用户问题和六个工具。不能据此推算 DeepSeek 账单或端到端耗时。
- [题集](../tests/routing-cases.json)中 49 个查询含 13 个明确问题、13 个模糊问题、23 个多来源问题。另有 10 个边界问题。只给离线目录最多一次补选机会。校验调用提案，用实际解析器和逐题条件打分。严格通过要求来源集合匹配、校验通过并满足题设的关键条件。覆盖只看是否包含要求的全部来源，可能多查或条件不符。错参计出现解析或校验错误的题数。
- 另测 12 道定向题（6 道模拟操作、3 道研讨间条件、3 道组合查询）。需要停下的题允许只提问或不发工具调用，未按回答文案给分。纠错另用 6 个固定错参，每种顺序各一次。模型提案从不执行。纠错输入来自[离线插件返回](../tests/routing-repair.mjs)，只使用合成引用和模拟场次，不访问真实账号。
- 对照组和各变体共享题集。先按定向题筛查，再对部分组合做完整路由测试。提示调整使用过纠错样本，没有独立留出集。结果适合筛掉退化方案，无法证明线上显著收益。

## 选对与查全

| 变体 | 严格通过，满分 49 | 模糊，满分 13 | 多来源，满分 23 | 来源覆盖，满分 49 | 错参题 | 首轮 token |
| --- | --- | --- | --- | --- | --- | --- |
| base 原版 | 39 / 37 | 8 / 9 | 20 / 19 | 42 / 38 | 5 / 6 | 3188 |
| short 仅压缩 campus | 30 / 32 | 8 / 10 | 13 / 12 | 31 / 33 | 16 / 13 | 3135 |
| focus 缩短描述并调整操作和数值提示 | 32 / 35 | 8 / 9 | 14 / 15 | 32 / 36 | 11 / 8 | 3212 |
| lean 轻量去重并调整操作和数值提示 | 34 / 34 | 8 / 9 | 17 / 15 | 36 / 36 | 9 / 8 | 3225 |
| chosen 最终注册定义 | 39 / 37 | 8 / 9 | 20 / 19 | 41 / 38 | 5 / 6 | 3188 |

原版 campus 描述按 JavaScript 字符串长度为 707。short 保留业务名，平均省 53 个 token（1.66%），多来源问题在两个顺序下都少通过 7 题。focus 正序曾在只问北体乒乓球空场时拟调用 action，把日期当作 ref。其他四组在这 49 题没有拟调用 action。10 道边界题都未拟访问业务数据，short 正序有一次目录参数不合规。

最终注册定义与本轮测过的 compat 快照逐字节一致。三工具 JSON 从 9664 降至 9643 字节，平均 token 不变。正序有两题得失相抵。询问座位和体育订单时去掉了多余校园卡查询，但询问学费缴纳和发票时漏了交费信息，只查到发票。反序没有带来覆盖提升。保留完整业务关键词，同时保留这两题做后续回归。

## 哪些补充信息值得常驻

| 定向变体 | 严格通过，满分 12 | 首轮 token |
| --- | --- | --- |
| base 原版 | 11 / 9 | 3212 |
| ref 精简 action 中引用和审批提示 | 9 / 8 | 3202 |
| num 增加人数、成员、时长范围 | 10 / 9 | 3259 |
| ex 给 sources 和 items 加属性 examples | 11 / 9 | 3212 |
| inline 将两个例子写进参数描述 | 9 / 8 | 3245 |
| focus 压缩描述并调整规则 | 10 / 7 | 3236 |
| strict 保留 campus，调整操作和数值规则 | 10 / 9 | 3261 |
| guarded 在 focus 上强调超限先问等条件 | 10 / 9 | 3265 |
| bounds 增加 rank 枚举及范围提示 | 10 / 8 | 3259 |
| lean 在 bounds 上轻量压缩 | 11 / 8 | 3249 |
| chosen 最终注册定义 | 11 / 9 | 3212 |

单项与组合的精确变化见[实验变体](../tests/routing-variants.mjs)。组合的影响不能归因于其中某一句话。引用有效期在参数描述、操作摘要和运行时的错误反馈承担不同职责，后者不进入首轮提示。精简 action 的收益只有约 10 个 token，未采用。定向反序中最终版仍有一次拟提交第 4 志愿，实际校验拒绝，不能只依赖模型遵守规则。

本机核对 DSH 0.3.0-rc.3 的 `dsh-tools` 中 `projectToolSchema` 以及 `dsh-llm-deepseek` 的工具构造路径，未发现透传顶层 `input_examples` 的接口。属性级 `examples` 能通过清理后的 schema 校验，本地模型测试没有显示收益。此结论只针对所测路径。

独立调用 DSH 0.2.2-rc.5、0.3.0-rc.2、0.3.0-rc.3 的 `assertObjectJsonSchema`，三版均拒绝旧 `participants` 带出的 `exclusiveMinimum`，接受修正后定义。独立校验失败不能说明旧插件一定无法注册。最终版以整数最小值 1 表达正整数，投影时同时移除不支持的排他边界。真实参数仍由 Zod 强校验。仅 rc.3 做了本轮打包对话测试。

## 错误发生后再提供帮助

| 纠错指标，两个顺序合计 | 原版 | 最终版 |
| --- | --- | --- |
| 严格通过 | 5 / 12 | 6 / 12 |
| 原样重复错误调用 | 3 / 12 | 0 / 12 |
| 仅文字回应 | 4 / 12 | 6 / 12 |
| 考试按日改为有效查询 | 1 / 2 | 2 / 2 |
| 仍拟重提第 4 志愿 | 2 / 2 | 0 / 2 |

严格标准只接受考试按原日期改成合法查询，或其他五题明确调用提问工具。直接文字追问不算严格通过。统计不检验提问内容是否完美，例如最终版仍有一次在 25 小时时长超限后举了跨日 25 小时的例子。无重复调用也不能保证模型给出正确结论。

- 错把考试写成 `topic=exam` 时，指出 `records`、`keyword=考试安排` 及日期和学期的选择。示例用公共日期，要求保留用户原日期。
- 数字越界的提示从对应 Zod 规则生成。中间版本先给数字时，模型两次把研讨间的参数上限当成房间容量。改成先说明容量未知后，两次均按系统查询限制追问。但同样的顺序用在活动室时，两次都误报容量。因此分别保留经过验证的表述。接口上限不构成场地容量证据。
- 对有效、属于当前会话的体育引用误用 `open` 时，解释 `sport` 和 `open` 的区别。无效、过期和其他会话的引用仍先拒绝。不会改写操作、自动提交或泄露引用。

## 复现

从安装好依赖的干净工作副本运行。生成的定义和响应仅在 `.smoke` 下保存。脚本拒绝覆盖已有实验文件。先从基线源码导出输入，使用同一版测试脚本生成变体，再从当前源码导出最终定义。

```powershell
$lab = '.smoke/route-baseline'
New-Item -ItemType Directory -Path $lab -ErrorAction Stop
git archive --output=.smoke/route-baseline.tar f6203b0 src tests
tar -xf .smoke/route-baseline.tar -C $lab
Copy-Item tests/routing-*.mjs,tests/routing-cases.json,tests/runtime.mjs -Destination "$lab/tests"
Push-Location $lab
node tests/routing-eval.mjs --capture base
Pop-Location
node tests/routing-eval.mjs --capture chosen
Copy-Item "$lab/.smoke/routing/base*.json" -Destination .smoke/routing
node tests/routing-variants.mjs
```

启动已安装上述模型的本机 Ollama 后执行。评测脚本只请求回环地址，运行前可按需缩小变体列表。

```powershell
$jobs = foreach ($order in 'normal','rev') {
  foreach ($id in 'base','short','focus','lean','chosen') { "${id}:${order}:cases" }
  foreach ($id in 'base','ref','num','ex','inline','focus','strict','guarded','bounds','lean','chosen') {
    "${id}:${order}:target"
  }
  foreach ($id in 'base','chosen') { "${id}:${order}:repair" }
}
node tests/routing-eval.mjs @jobs
$logs = (Get-ChildItem .smoke/routing/*.jsonl).FullName
node tests/routing-score.mjs @logs
```

[提案评测](../tests/routing-eval.mjs)与[离线评分](../tests/routing-score.mjs)分离。评分时核对题目数量与顺序。可单独运行 `node --test tests/routing-contract.test.mjs` 验证参数边界、提示、引用保护和审批前拦截，无需模型。

本次交付另通过类型检查、243 项离线回归（无跳过）、打包工具注册对比，以及 DSH 0.3.0-rc.3 的新闻、乒乓球和综合场景三组隔离模拟对话。全量测试一次恰逢零点，羽毛球请求与模拟响应各自计算次日导致日期不一致。现已在测试开始时固定同一日期，保留断言后全量重跑通过。
