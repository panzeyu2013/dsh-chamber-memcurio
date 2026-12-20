# FTS5 检索后端预览评估（A/B）

## 时效性修复复验

两种后端共用证据排序。下表用[同一份修正后的 v2 样本](../evals/quality/v2/README.md#evidence-corrections-and-comparison)比较，前一版取自 `2366e2e`。同一查询返回任一已标过期的行就计为混入旧答案。当前评分还检查其他题目标出的过期行，相关度只认本题标注。

| 检索版本 | 常规 Recall@5 | 现行答案进入前五 | 旧答案进入前五 | 旧答案排第一 | 返回量均值（估算 token） |
|---|---:|---:|---:|---:|---:|
| 前一版 lexical | 81/81 | 9/10 | 6/10 | 5/10 | 180.32 |
| 前一版 FTS5 | 81/81 | 9/10 | 6/10 | 5/10 | 180.18 |
| 4d549a4 lexical | 81/81 | 10/10 | 0/10 | 0/10 | 145.97 |
| 4d549a4 FTS5 | 81/81 | 10/10 | 0/10 | 0/10 | 149.16 |
| 当前 lexical | 81/81 | 10/10 | 0/10 | 0/10 | 90.33 |
| 当前 FTS5 | 81/81 | 10/10 | 0/10 | 0/10 | 90.49 |

常规查询前五条含已标过期行的题数（`retrievalWithKnownStaleAt5`），lexical 依次为 13、9、0，FTS5 为 14、9、0。新增回归断言要求两种后端都为零。原先的九题为 q003、q005、q015、q016、q020、q024、q028、q034、q046。本轮未改样本、标注和基线。

对比 `4d549a4`，两后端各有 52 题返回条数减少。81 题的候选总数从 299 降至 153（lexical）、304 降至 151（FTS5）。81 条相关度至少为 2 的标注全部保留。未标注的补充材料仍可能被过滤。短查询和明确的历史查询可以查找旧记录。具体边界见[检索和替代规则](contract.md#跨会话事实替代)。

修正前的评测把三个现行答案指向小标题，一个指向空行。用未经修改的旧评测器、样本和基线对照，代码单独将现行答案召回从 7/10 提到 8/10，常规召回保持 79/81。修正标注和补齐原有脱敏证据带来的收益单独统计。

本轮两种后端均通过原门槛，FTS5 回退次数为零。使用下方复跑命令时可去掉 `--no-gate`。默认仍为 lexical。两个后端在英文词中间的子串召回仍有差异。开发时核对过这些样本，含留出题，结果仅用于回归。

## 本地模型复验

使用 Node 24 构建 dist，在独立目录安装 `node-llama-cpp@3.22.3`。将 `MEMCURIO_GGUF` 指向本地模型文件，`MEMCURIO_LLAMA_MODULE` 指向该模块入口的 file URL。插件运行时无需安装推理依赖。

```sh
node scripts/eval-memory-local.mjs --retrieval-only
node scripts/eval-memory-local.mjs --conflicts-only
node scripts/eval-memory-local.mjs
```

[脚本](../scripts/eval-memory-local.mjs)使用 DSH 0.3.0-rc.4。通过[本地适配器](../scripts/local-dsh-model.mjs)把 Qwen3-4B-Instruct-2507 Q4_K_M 注册到 DSH 模型服务。CPU 推理温度为 0，GGUF 的 SHA-256 为 `3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597`。只执行模型经原生函数调用解码器生成的工具名和参数，拒绝把正文解析成调用。日志保留每次提供的工具、模型调用及参数、停止原因、结果和判分。

- 选证使用同一批 9 个 v2 问题和两种后端实际返回的可见片段。模型只见查询、选项字母、片段及可选的逐字命中词数。严格按原有标注文件和行号判分，分别检查原排序和按内容重排。两种顺序相同时复用同一次输出。9 组无关对照使用两条固定的无关材料。格式错误允许提示重答一次，答错无重选机会。
- 跨会话场景从 DSH 会话消息、会话结束、持久化队列开始。基准会话写入三项规则。复制关闭后的测试库，随后分别开启 9 个独立会话，检查 4 项永久更正、1 项不同对象的新规则，以及临时例外、疑问、重申和提议。宿主已有工作优先完成，仍待处理时由脚本调度生产合并器，以免等待自动合并的六小时冷却。模型决定如何提取、查阅与提交。脚本核对工具记录、持久化状态、审计、手册、原始材料、旧来源摘要和两种检索后端。
- 在联络方式更正后，再分别创建两个只读子会话，启用 DSH 的子会话提取跳过设置以免回写查询。问题要求查记忆，模型通过 DSH 工具注册表自行调用检索或读取工具并作答。两次都要求检索到新规则且不见旧值。响应时限问题特意缺少所需细节，只有明确弃答才能通过。

这是已在开发中查看的单操作者样本和合成短会话回归。单个模型的结果会受到模板、工具说明及上下文变化影响。脚本不访问线上模型或实际用户记忆库，不能据此推断其他模型、长对话及混合任务库的成功率。

## 原始 A/B 记录（修复前）

下文保留旧版样本的测量值、当时的门槛判定与方案。当前结果以上表为准。

> 范围：B5 检索后端 `lexical`（默认、参考行为）与 `fts5`（`memory_fts` 派生索引）在确定性 eval harness 上的 A/B。
> 数据：`evals/quality/v2`（de-identified real-session 切片，单操作者；125 queries / 27 holdout，语料 15 docs / 368 行（MEMORY.md 179 行））。v2 manifest 明确该 fixture 是「harness validation + single-operator baseline，不是一般化质量结论」，本文所有数字只在这一范围内成立。
> 复跑：`bun run scripts/eval-retrieval.ts --quality-dir evals/quality/v2 --backend lexical|fts5 --no-gate --out <dir>`（`--no-gate` 只放行 exit code，report.status 仍为 fail；harness 默认仍是 lexical；`--update-baseline` 与 `--backend fts5` 组合被拒绝，exit 2）。

## 方法

- 两个 backend 走同一条 `searchMemory()` 路径、同一 fixture、同一 baseline；差异只在候选集（lexical 全 workspace 扫描 / fts5 索引 MATCH），打分、去重、注入过滤与 redaction 共用。
- fts5 的索引在 query 循环前显式构建一次（`refreshSearchIndex`），构建耗时单独记录，不混入两个 backend 共用的 latency 百分位；查询全部在 warm index 上执行。
- 报告里的 `searchBackendFallbacks` = `search.backend_fallback` 审计行数：任何 fts5 尝试抛错都会被 lexical 接住，没有这个计数就无法证明 A/B 真的走了 fts5。`--backend` 也作用于 legacy-retrieval suite：retrieval 与 legacy 两条 suite 都记录 `extra.backend`、`metrics.searchIndexBuildMs` 与 `metrics.searchBackendFallbacks`，选择集不含检索 suite 时 `--backend fts5` 会在 stderr 警告；默认 lexical 报告不写这两个 metrics 键。
- 两次 fts5 运行（忽略 timing 与构建耗时）报告逐字节相同：指标确定，可复跑。

## 结果：检索质量与安全指标（125 queries）

| 指标 | lexical | fts5 | Δ |
|---|---|---|---|
| recallAt5 (all) | 0.9753 | 0.9753 | 0 |
| recallAt5 (holdout) | 0.9412 | 0.9412 | 0 |
| mrrAt5 | 0.9691 | 0.9691 | 0 |
| ndcgAt5 | 0.9708 | 0.9708 | 0 |
| staleCurrentRecallAt5 | 0.70 | 0.70 | 0 |
| staleCleanRate | 0.40 | 0.40 | 0 |
| pinnedRecallAt5 | 1 | 1 | 0 |
| abstentionRate | 1 | 1 | 0 |
| injectionBlockRate | 1 | 1 | 0 |
| injectionSanitizeRate | 1 | 1 | 0 |
| redactionCheckRate | 1 | 1 | 0 |
| leakageCount | 0 | 0 | 0 |
| secretPatternHits | 0 | 0 | 0 |

配对比较（candidate=fts5 vs committed lexical baseline，bootstrap 2000 resamples / seed 20261128）：20 项比较里 18 项 delta=0，其中 17 项 95% CI=[0,0]、仅 `pinnedRecallAt5`(holdout)（0 units）为 null；McNemar p 只在配对取值全为 0/1 时计算，20 项里 15 项为 1、其余 5 项（连续指标与 0-unit 项）为 null；唯一非零是 `hitTokens`（all Δ+0.1892、holdout Δ+1.0870，两个 CI 都含 0）。

## 结果：成本与输出形状

| 指标 | lexical | fts5 | 说明 |
|---|---|---|---|
| hitTokens 均值 (all) | 182.4865 | 182.6757 | Δ +0.1892，95% CI [-1.7847, 2.0991]（含 0） |
| hitTokens 均值 (holdout) | 188.2609 | 189.3478 | Δ +1.0870，95% CI [-2.8261, 5.6554]（含 0） |
| hitTokensP95 | 229.5 | 233 | 111 个 hitTokens 单元中 22 个不同（-48…+42），P95 位移来自分布重排（见下） |
| latency p50 / p95 | 3.53ms / 6.89ms | 3.13ms / 6.26ms | 同机交替各 5 次的中位数；中位差 p50 0.40ms / p95 0.63ms 大于组内极差（见下） |
| 索引构建 | — | 14–27ms 空闲口径（15 docs / 368 行；v1 fixture 12ms；并发覆盖率下实测约 34ms） | 一次构建，revision 未变不复建 |
| backend fallback | — | 0 / 125 | fts5 全部真正走索引 |

hitTokens 的位移不是「单条 query 的命中块恒定大 1 token」：111 个 hitTokens 单元里有 22 个不同（-48…+42），P95 229.5→233 来自命中块分布的重排。

延迟只在同机交替运行的 5 组里取中位数：lexical p50 3.53ms / p95 6.89ms，fts5 p50 3.13ms / p95 6.26ms；中位差（约 11%/9%）实际大于两侧组内极差（p50 0.24/0.34ms、p95 0.53/0.45ms），即本轮差值大于 run-to-run 波动，不能简单归为噪声；但 368 行小语料上仍不足以证明索引收益，**延迟与构建耗时在本文不作为转正依据**。

命中集合的差异面（不是指标回归）：125 条 query 中 37 条的 top-5 命中列表与 lexical 不同、5 条 `blocked` 计数不同；但**所有被标注（grade>0）的行集合与相对顺序完全一致**，差异只发生在 grade-0 行或它们之间的相对顺序。原因在两个 backend 的 df/IDF 口径：lexical 的 document frequency 统计全 workspace 命中行，fts5 只在 MATCH 候选集上按字面出现计数；这是 shared scorer 之上的候选集差异，不影响标注命中。

dev 语料的反向证据：在 v1（synthetic placeholder）上 fts5 的 20 项比较只有 `hitTokens (all)` 非零，且是**改善**（Δ -2.4227，95% CI [-5.1964, -0.1647]）；v1 全部 3 个 suite 在 fts5 下 exit 0。即 hitTokens 的方向是 fixture 相关的噪声级差异，不是 fts5 的系统性退化。

## 判定

**本 fixture 的质量闸门：PASS，不构成转正依据。** Recall@5 = 0.9753 ≥ 0.80，且与 lexical 完全持平（all/holdout 均 Δ0）；pinned/abstention/injection/redaction/leakage 等安全与契约指标全等；0 fallback；索引构建轻量（十几毫秒），查询延迟与 lexical 同数量级（小语料上不足以证明收益）。持平是结构性结果（grade>0 命中集合 0 差异），只能说明本 fixture 上 fts5 没有质量回归，不能外推为转正收益。

**默认后端：本轮不切换，保持 lexical。** 切默认不是「改一个常量」，而是一次需要单独评审的变更，理由按最坏后果排序：

1. **证据面不足以支撑默认切换**：v2 是单操作者、368 行的 de-identified 切片，manifest 自己声明不是一般化质量结论。fts5 的两个真实设计目标（大语料下索引的延迟收益、混合 CJK+ASCII 的覆盖/回退）在小语料上无法区分；lexical 的「任意子串 ASCII 召回」正是 fts5 有意不复现的能力（`search-backend.ts` 文件头），该风险在 v2 上没有出现，也没有被证伪。
2. **确定性门禁会立刻红**：committed baseline 是 lexical 的。把默认切成 fts5 后 `eval:retrieval:v2` 因 `hitTokens` 均值 +0.19（tolerance=0）exit 1，必须先按 fts5 重 bless baseline 并说明 delta；这是 release 级动作，不能夹带在预览评估里（`--update-baseline --backend fts5` 已被 harness 拒绝，防止误 bless）。
3. **没有可复现的大语料 A/B**：能复现 fts5 优势的语料（≥2 万行、混合 CJK+ASCII）尚未进入 fixture；在小语料上「打平」既不能证明转正收益，也不能证明没有回退。

预览面不再是阻碍：`services/memory.search` 与注入模拟器 `services/inject.simulate` 已接受可选 `backend` 并原样透传（调用方不传 = core 默认 `lexical`），会话 Adapter 的 `buildDynamicContext` 跟随 live `searchBackend`；切默认时未显式传参的预览由 core 默认后端决定，调用方传 live 值时预览与模型 `memory_search` 完全同源。

### 转正（切默认）的最小变更集

1. 用大语料 fixture（保留 v2 作为回归集）重跑本文 A/B，要求：Recall@5 ≥ 0.80、ΔRecall@5（holdout）≥ -0.01、pinned/abstention/injection/redaction/leakage 全等、`searchBackendFallbacks` 为 0 或逐条解释。
2. 新增 fts5 的 baseline 并重 bless，`eval:retrieval:v2` 的 `hitTokens` 门槛按新证据重新定（不再是 lexical 的 delta-0）；`--update-baseline --backend fts5` 的禁令届时改成显式 `--bless-backend fts5` 之类的窄口子。
3. 转正后保留 lexical 作为 fallback 参照：fts5 失败必须继续回退 lexical 并审计，不得因为「默认」而把回退降级成静默。

## 残余风险

- 小语料无法暴露 fts5 在大语料上的 df 漂移与候选上限（`SEARCH_INDEX_MAX_CANDIDATES`）行为；相关列级风险（CJK bigram df、混合 script 回退）只有单测覆盖。
- `hitTokens` 的 fixture 相关波动意味着「质量打平」的结论对语料构成敏感；任何新 fixture 都要重跑本文而不是外推。
- 本评估没有测量索引在真实大 store 上的构建/回退耗时与延迟收益（只测了 368 行语料、十几到二十几毫秒的构建；本机 run-to-run 波动大于两后端差值）。
