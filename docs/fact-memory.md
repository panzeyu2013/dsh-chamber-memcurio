# 事实级记忆

DSH 的一个会话可以产生多项记忆，每一项都可以独立失效。手册仍可编辑，SQLite 保存来源、版本、审阅决定和可见性依据。模型负责判断语义，宿主负责核对证据、隔离范围和发布。代码入口见 [事实版本](../src/core/facts.ts)、[提取](../src/core/extract.ts)、[审阅](../src/core/preferences.ts)、[发布](../src/core/consolidate.ts) 和 [读取](../src/core/visibility.ts)。

## 一个更正的生命周期

假设同一项目原来约定交付 PDF，每周五开会。用户后来改用 Markdown，并明确废止 PDF。

1. 采集器给完整的用户陈述编号。助手回复、工具输出、摘要不具有用户身份。模型用 `save_preferences` 选择原句。混合对话里明确废止旧约定却被跳过时，提取器最多再请求一次核对。第二次仍跳过就不产生候选。
2. 写入暂存结果的事务建立候选版本。如果同一范围、主体和事项有唯一已生效的旧值，且新句含明确修订信号，候选进入 `disputed`。公开读取会暂时隐藏该旧断言和缺少逐行归属的导览摘要。周五会议仍可查，尚未批准的 Markdown 也不会被当成当前结论。
3. 有可用模型的用户偏好批次可提前触发自动合并。模型先用 `preview_preferences` 选择新增、替代或舍弃，再检查原文与手册预览，另一次调用 `finish_preferences` 才能提交。普通写入器也必须核对旧手册、新旧来源、时间、组范围和具体原句。冲突尚未解决时，不能用跳过或漏填替代关系结束审阅。
4. 提交前重新检查手册、候选、租约和剪枝条件。先按恢复协议准备文件，再在同一 SQLite 提交中更新事实、已审版本、退役标记和发布代次。中途崩溃沿用已有恢复流程，恢复期间各读入口降级。FTS5 按需刷新。
5. 旧版本进入 `superseded`。新版本沿用其 `fact_id`，通过 `replaces` 指向旧的 `version_id`。后来切回 PDF 要重新提供证据并通过审阅。新事实不靠清空全部历史记录来恢复可见性。

## 存储和迁移

| 表 | 含义 |
| --- | --- |
| `memory_facts` | `version_id` 标识来源、修订时间和规范化原句摘要的组合。`fact_id` 串起已核实的替代链。记录来源文件、原句在回顾文件中的行号、范围和主体摘要、事项、状态、有效及结束时间。 |
| `fact_evidence` | 记录受支持的原文选择对应的脱敏证据哈希、从 1 开始的消息项和行号，以及用户、助手或工具角色。原始检查点按队列策略保留。 |
| `memory_reviews` | 每个来源最近审阅的修订和未采纳的原句摘要。`*` 表示整份跳过。已跳过的证据只供审计或重新审阅。 |
| `extraction_receipts` | 记录成功空闲任务的配置身份、暂存时间和连续增量次数。任务被清理时同步删除。 |

这些表不另存原句正文。`pending` 表示待审，`active` 表示已采纳，`disputed` 表示存在待核验关系，`rejected` 表示未采纳，`superseded` 表示已替代，`forgotten` 表示显式遗忘，`expired` 表示已过期或退出当前版本。`stage1_outputs.status='selected'` 只说明该来源通过了审阅流程。状态接口的 `facts.versions` 给出各状态计数，`facts.oldestPendingAt` 显示最早待处理来源的生成时间。

在 v12 迁移完成后创建增量表。首次打开旧库时，在事务内从当前手册引用、原句、来源修订、退役标记和仍保留的审计回执中恢复能核实的关系，再写入 `fact_ledger_version`。既有 Markdown 文件不会因打开数据库被重写。无法核实的改写、遗漏的历史回执和缺失原文位置不编造关联。未归属的旧材料仍按原有文档和引用规则读取。升级前宜保留完整库备份，旧版本程序不识别新审阅状态。

## 作用范围和边界

- 同一来源的后续检查点会保留仍生效的独立偏好。识别到更晚的会话起点后，复用会话 ID 的空闲检查点才可越过旧的会话结束检查点。迟到的旧事件无权覆盖新值。
- 原句偏好每批至多 8 行，每行至多 384 个 UTF-16 码元。紧凑审阅限单个新来源、至多 16 个旧来源、24 条旧规则和 16,000 字节的证据与问题。其他任务组原样保留。超出限制、手工修改、跨范围或无法无损重建时交给完整审阅流程。
- 主体和事项识别覆盖部分中英文表达。识别结果可以阻止跨项目、跨事项的误替代或在审阅前临时隐藏旧值。它不能独自批准替代，也无法识别所有别名、隐含语义或长距离指代。
- `save_observations` 只接受短技术会话中的原文序号，保留角色与原有措辞。助手提供的线索带 `unverified` 标记。技术提取的数量不能代表核实或最终采纳的数量。自由文本的同义改写仍需要模型核实。
- 读取当前手册、回顾和原始材料时按来源屏蔽拒绝及退役原句。带 `disputed` 的搜索结果表示库里有待核验关系。已注入模型的旧消息无法从历史上下文撤回，系统指引会在失效后要求重新查证。查不到直接支持所问属性的证据时应弃答。
- 使用计数和硬删除优先采用具体 Task 引用。多个来源共享一段文字时，只删除能确认失去唯一支持的内容。缺少明确归属的旧段落仍需人工核对。硬删除清理目标的版本、证据指针、审阅状态、提取任务和派生索引，沿用存储原有的历史与备份清理策略。

## 成本控制

- 同一会话起点、工作目录、路由、元数据和证据一致的结束事件可复用已完成的空闲结果。若空闲提取已明确跳过，后续证据严格追加且未截断、脱敏或命中注入告警，模型可只看前 4 项重叠及新增内容。连续 7 次后刷新完整上下文。已保存、前缀变化或换模型时恢复完整输入。持久队列仍保留有界的完整检查点供重试。
- 自动合并遵守 `maxAgentSteps` 和失败退避。普通工作仍按冷却调度。候选拥挤时给超时待办或用户偏好保留名额。一次最多审阅 16 个新来源，另受字节预算限制。
- DSH 搜索工具默认返回 5 条，允许请求 1 到 50 条。模型只接收主要定位、正文、匹配提示及必要状态。集成 API 保留完整定位和分数。评估报告分别列出展示预览估算和实际工具 JSON 的字节数及 token 估算。
- FTS5 保存文件大小、纳秒级修改和状态变更时间、行数和索引条数。当基线完整、清单和正文计数一致时，只更新变化文件。部分索引、显式重建、预算不一致和大规模删除会重建。更新失败时沿用词法检索回退与审计。

## 离线验证

在仓库根目录构建 `dist`，设置 `MEMCURIO_GGUF` 和 `MEMCURIO_LLAMA_MODULE` 指向本地 GGUF 和 node-llama-cpp。验证脚本只使用临时工作区。测试中的用户原文和助手确认是固定输入，真实模型生成工具选择和参数，宿主执行。跨会话写入由插件调度。`--dialogue-only` 包含没有工具提示的自然问题，其他指定查证的问题用于检查选证和弃答。`--retrieval-only` 单独测试给定候选的选证，不能替代宿主端到端验证。

```bash
node_modules/.bin/tsc
bun run test:disk --jobs=4
node scripts/smoke-node-sqlite.mjs
bun scripts/eval-retrieval.ts --quality-dir evals/quality/v2 --backend lexical --out .scratch/quality-lexical --quiet
bun scripts/eval-retrieval.ts --quality-dir evals/quality/v2 --backend fts5 --out .scratch/quality-fts5 --quiet
node scripts/eval-memory-local.mjs --dialogue-only
node scripts/eval-memory-local.mjs --conflicts-only
node scripts/eval-memory-local.mjs --extraction-only
node scripts/eval-memory-local.mjs --retrieval-only
node scripts/measure-memory-local.mjs
bun scripts/bench-memory.ts --large
```

`measure-memory-local.mjs` 使用真实分词器，20 轮提取采用固定跳过的计量通道。`bench-memory.ts` 使用合成语料。两者都不衡量真实模型的推理正确率。
