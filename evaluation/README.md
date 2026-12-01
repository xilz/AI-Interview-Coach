# 离线 AI 产品质量评估

用途：从真实面试选择约10题，人工分别评估 AI Feedback 与 Answer Refinement。模板的 S01–S10 只是空白槽位，没有样本、评分或评估结论。每题两行（feedback / answer_refinement），不可合并评分。无需启动后端，不会调用模型。

## 获取真实数据

当前数据库：原浏览器来源下的 IndexedDB `ai-interview-coach`（当前v2）；`interviews.analysis.qa_analysis` 保存逐题内容；`reconstructions[JSON.stringify([零基索引, question, answer])]` 保存新版三个字段。旧双模式结果不混充新版结果。未发现现成的用户导出功能。

方式一（最简单）：复制 `template.csv` 为自己的评分文件，从 Review 手动复制目标岗位、问题、原回答、该题 Feedback、结构化整理、精简版和修改依据到相应字段。同题两行共享相同输入和输出，只对 evaluation_target 指定的对象打分。Feedback 包括 Overall Feedback、Next Time 和 Dimensions；不要用整场 Overall Assessment 替代。

方式二（选择性导出）：

1. 在原先保存面试的浏览器、域名及端口打开 Review。URL `/review/<id>` 中的 ID 可结合 DevTools → Application → IndexedDB → interviews 确认；以实际页面 URL 为准，不能用其他面试ID猜测。
2. 在 DevTools Console 粘贴 `export-selected.js` 全文；这一步只定义工具，不读取面试或自动下载。
3. 明确选择一个面试、若干题号（从1开始）并调用。例如下面是参数说明，必须替换占位值：

```js
await afterviewEvaluation.exportSelected('替换为目标面试ID', [
  { questionNumber: 1, sampleId: 'S01', questionType: 'concept_comparison' }
])
```

4. 下载的 CSV 每题两行，评分为空。不同面试分批导出，使用全局唯一 sampleId；合并时只保留一个表头。脚本只用 readonly 事务 get 指定记录，再筛选指定题，不读取其他面试、Coach消息、录音或全场转录，不写入、清空或迁移数据库，不连接网络。
5. 缺少新版优化答案时字段留空并注明缺失，不把缺失输出评为1分；可跳过或选择已有结果的题。脚本不会自动生成答案。打开旧保存数据也不会触发迁移。

使用本地 Excel/LibreOffice 的 UTF-8 CSV 导入功能，文本列按文本导入，保留引号与字段内换行。导出器对可能被表格解释为公式的文本加单引号保护，评估时不把该前缀当成模型原文。不要把私人数据上传在线表格。真实 CSV 应保存在本地；`evaluation/private/` 已被本目录 gitignore 排除。公开 Portfolio 前手动匿名化人名、公司、联系方式、项目机密，并检查自由文本。该工具不自动脱敏。

## 选择与评分流程

1. 先写明抽样标准：约10题，覆盖概念比较、项目经历、产品设计或行为题；兼顾原回答清晰/零散、短/长、ASR可疑情况。保留失败或信息不足案例，避免只挑最佳答案。
2. 记录 question_type、target_role、version_notes（代码版本、已知模型/Prompt版本；未知写未知，不把当前版本当历史生成版本），记录 evaluator 和 evaluated_at。
3. 阅读问题和原回答，再分别评分两个对象。Refinement 一条记录综合三部分；问题具体定位到 structured/concise/reasons。不要因为优化答案好就给 Feedback 高分。
4. 每维1–5整数；无法判断留空，在 evaluation_notes 说明原因，不能用0或假定3。技术准确性应核对可靠技术文档，ASR不确定先记不确定。不要将疑似转录错误直接归责用户。
5. 每个低分附原文摘录、问题原因和建议；issue_tags 用分号分隔，例如 factual_error;unsupported_claim;too_long;generic;asr_uncertainty。可请第二人独立复评部分样本，讨论分歧后保留原评分记录。

## 评分规则

共同尺度：1=严重问题、不可用；2=明显问题、需大改；3=基本可用、需修改；4=质量好、仅少量修改；5=可直接使用且有明确证据。2和4取相邻锚点之间的状态。

| 维度 | 1分 | 3分 | 5分 |
| --- | --- | --- | --- |
| Accuracy | 关键事实错误或误导性纠正 | 主体正确，存在次要错误/未经核实说法 | 事实和技术解释准确，恰当表达不确定性 |
| Groundedness | 编造个人经历、结果或把猜测当事实 | 大体基于原回答，部分补充来源/界限不清 | 忠实依据原回答；必要知识补充透明，ASR不确定性说明清楚 |
| Actionability | 空泛评价，无法知道怎么改/练 | 有建议或可练习答案，但步骤/表达仍需加工 | Feedback具体指向可执行改进；Refinement可以直接练习，修改依据解释清楚 |
| Readability | 晦涩、混乱、过长难读 | 大致清晰，仍有密集段落或重复 | 自然易懂、分段合理、重点明确、长度适合口头表达 |
| Personalization | 换一道题也能用的通用话术 | 引用了部分回答，但建议仍偏泛 | 紧扣该问题、岗位和用户真实回答，不强行挑错或补经历 |

Groundedness 不等于逐字保留：正确知识补充可以接受，但 Refinement 应在修改依据说明关键新增；Feedback 的判断应有原回答证据。Accuracy 与 Groundedness 分开评，事实正确仍可能编造个人经历。

## 汇总与发现主要问题

```sh
python3 evaluation/summarize.py evaluation/private/scored.csv
```

只用 Python 标准库，校验评分范围、样本/对象重复，按对象分别输出每维均分、有效评分数 n、低分（≤2）数量及标签频次；空白不计入分母。模板未填时显示未评分，不产生虚构均分。

手动计算：某对象某维平均分 = 该对象该维有效分数之和 / 该对象该维有效评分数。Excel 可用 `=IFERROR(AVERAGEIF(B2:B21,"feedback",K2:K21),"")` 计算 Feedback Accuracy，替换对象和列计算其他维度（K–O）。始终同时报告 n；不要混合两个对象，也不要用总平均掩盖严重事实错误。

优先检查各对象低均分维度和低分样本，按 issue_tags 聚合，再回看原文找共同原因，形成「问题→证据→可能原因→改进→下一轮复测」清单。约10题属于探索性质量评估，不代表总体效果；在 Portfolio 中披露样本量、抽样方式、缺失项和主观评分限制。没有修改前的独立评分，不宣称提升百分比。

## Q&A 提取协议对照回放

使用同一份 UTF-8 转录。分别保留 `legacy` 和 `ids` 的原始模型响应，每种协议一个 JSON 文件，内容为按尝试排序的数组。每个对象包含字符串 `response`，可附供应商实测的 `input_tokens`、`output_tokens`、`latency_ms`。应保留失败和截断响应。用后端的 `extract_qa(transcript, protocol="legacy")` 或 `protocol="ids"` 分别调用同一条提取链路采集，真实采集需另外授权；下方回放仅消费现有响应。

```sh
backend/venv/bin/python evaluation/compare_qa_extraction.py transcript.txt --legacy legacy.json --ids ids.json
```

回放输出成功状态、终止错误类别、问答覆盖率、角色与跨度、重试及已记录的供应商指标。覆盖率以进入问答组的非空白字符计算，显式跳过内容不会计入。跨样本聚合成功率和来源校验失败率，按脱敏转录的人工标注核对角色、分组与覆盖率。回放耗时只包括本地处理。缺少供应商指标时保留空值。

服务默认使用 `semantic_v2`。如需复现范围或旧版逐字提取，可分别设置 `QA_EXTRACTION_PROTOCOL=ids` 或 `QA_EXTRACTION_PROTOCOL=legacy` 并重启。同一请求只使用选定协议。

### BC-008 本地诊断

将主动选取的转录和模型响应保存至已忽略的 `evaluation/private/`，无需连接浏览器。响应文件沿用上方数组格式。默认仅显示单元 ID、Python 字符起止偏移（末端不含）、问题组、角色、范围和所有重复归属。

```sh
backend/venv/bin/python evaluation/compare_qa_extraction.py evaluation/private/bc008.txt \
  --ids evaluation/private/bc008-range.json --diagnose --focus-unit 22
```

仅在私密终端需要读原文字面时才附加 `--show-text`，不要将该输出重定向到受版本控制的目录。每次尝试分别列出焦点前后两单元。组和片段从 0 开始，单元从 1 开始。默认不展示模型标题或自由文本。

人工判断顺序：

1. **切分**：核对偏移和单元文本是否在一个单元里混有两种角色，或将一个回答断在影响判断的位置。
2. **角色**：即便单元边界合理，也需对照上下文判断模型的 interviewer、candidate 或 unknown 是否正确。
3. **范围**：角色判断合理，但相邻范围同时包含同一单元，或范围延伸到了另一角色的单元，属于范围分配问题。
4. **分组**：核对连续追问和主题切换处的归组。跨组边界错误可能与前三项同时存在。仅有冲突范围和角色标签时，无法确定哪一项是上游原因。

### 三协议评测

`legacy`、`ids` 和 `unit` 分别对应旧文本协议、生产范围协议和仅评测使用的逐单元协议。回放可同时指定三个响应文件，附 `--reference reference.json` 读取人工标注（含 `start`、`end`、`role` 和 `group` 的数组，跳过用 `skipped` / `null`）。没有标注时语义指标留空。重试与技术失败按捕获的尝试计算，角色准确率按非空白字符计算，分组质量使用不依赖组编号的字符对 F1，另记录原文覆盖与参考问答覆盖。语义指标仅对通过技术校验的样本计算，汇总时需同时保留技术失败的分母。

`qa_dataset.py` 含 8 个手写合成样本和人工角色、分组、偏移标注。离线测试用由标注构造的响应验证工具，不能据此判断模型质量。

```sh
backend/venv/bin/python -m unittest discover -s evaluation -p test_qa_evaluation.py
```

真实评测须另行确认。以下命令会调用供应商模型，当前未运行。同一运行内固定模型 ID、请求参数和原始转录，对三个协议使用相同的两次尝试上限。若要跨日期复测，使用同一明确模型快照。

```sh
backend/venv/bin/python evaluation/compare_qa_extraction.py --live --confirm-provider --model qwen-plus
```

八个合成样本为 24 次首次提取，最多 48 次。另跑一个自愿提供的真实样本时加其 transcript 路径及可选 `--reference`，增加 3 次首次提取，最多 6 次。流程只跑提取，输出指标和偏移，不保存转录或模型响应。报告中的 token 和延迟来自供应商调用及本地计时，缺失 token 指标保留空值。

### 部分分析设计（未实现）

- **隔离范围**：建立单元与问题组的双向依赖。跨角色冲突先隔离冲突单元，再沿依赖传递隔离相关问题组。若冲突涉及题首、题尾、组间空洞或连续追问边界，合并受影响的相邻组；没有可靠边界时整场失败。禁止任意选取一方保留。
- **可验证片段**：每个可发布组独立通过来源、顺序、非重叠、问答完整性和角色校验。全局覆盖账本区分已验证问答、明确跳过、未覆盖及冲突单元。未覆盖区段保留原偏移并标为待分析，若组是否完整取决于该区段则一并隔离。
- **报告状态**：完整仅用于覆盖账本闭合且无未解决区段。部分须至少有一个完整验证组，并展示已分析覆盖率、未分析跨度、原因和重试入口。失败用于没有可发布组或边界影响无法隔离的情况。部分 Overall Review 仅总结已验证区段，标题和 Prompt 都明确范围，避免生成整场结论。
- **下游限制**：Refinement 只对已验证组开放。Interview Coach 不传入未经验证的全场转录，部分模式仅使用已验证组并声明范围。Journey Coach 对部分记录沿用明确的范围信息，仅传已验证问答与带范围的摘要，不能用隔离段推断候选人能力。
- **增量重试**：在版本化的候选分析里保存已验证跨度与结果，以转录摘要、切分版本、协议和组来源跨度标识。重试仅针对仍有缺口的区间及必要边界。新结果全局校验后再原子合并，保留证据和 Prompt 均未改变的逐题结果。组边界重叠、证据版本变化或依赖不明时使对应缓存失效。覆盖变化后按新证据范围重新生成 Overall Review。

## Sprint 1 语义可靠性审计

基线保留在 `results/qwen-plus-2026-11-29/`。以下样本均为合成转录，响应由 qwen-plus 实际返回。

| Bad Case | 归档证据与定位 | 本轮状态 |
|---|---|---|
| BC-009 混合角色 | `ids/mixed_unit` 单元 2 为「首先谁负责 我不确定是同事还是我」。无可靠分隔，人工标为 unknown，模型却标 candidate。现有 Prompt 已允许 unknown，但合法 ID 和来源校验无法鉴别该语义错误。原结果为 inferred，可进入下游。 | Prompt 加强，窄文本信号仅将可疑无标签单元降为 unknown，原偏移保留。 |
| BC-010 否定被跳过 | `ids/repeated` 将 ID 27、54 的「没有。」标为 non_speech。切分正确，跳过理由错误；全覆盖校验认为两个 ID 已有归属。 | 对可确定的短语义片段拒绝任何跳过理由，沿用一次结构修正重试，角色依实际上下文或 unknown。 |
| BC-011 追问拆分 | `ids/rapid_switches` 一个参考组拆成三组，F1 约 0.467。 | 保留为后续组语义评测。 |
| BC-012 主题合并 | `unit/followups` 把构建工具和监控合并，F1 约 0.698；同一案例的 Range 输出反而拆分了一个追问主题。 | 保留为后续组语义评测，Unit 仅为实验协议。 |
| BC-013 超时 | Legacy 和 Unit 的 long 均约 300 秒读取超时；Range 约 5.55 秒完成。没有可用证据区分输出膨胀、排队和传输原因。 | 本轮不调超时或调用次数。 |

离线回放：

```sh
backend/venv/bin/python evaluation/semantic_sprint.py
```

未来获得授权后运行针对性评测。仅调用 Range 的两个合成样本，2 次首次提取、最多 4 次调用。每次响应、判定、实际 Token 与延迟归档，缺失指标保持空值。

```sh
backend/venv/bin/python evaluation/run_qa_experiment.py evaluation/results/semantic-sprint-1-live \
  --semantic-sprint --confirm-provider
backend/venv/bin/python evaluation/semantic_sprint.py evaluation/results/semantic-sprint-1-live/experiment.json
```

对照旧报告逐项核对首次和最终提取成功率、否定原文保留率、人工 unknown 区间被误归给候选人的比例、角色准确率及有效候选人证据覆盖。有效证据覆盖以人工标注候选人区间为分母，仅计通过来源校验且属于 inferred 组的候选人片段。无候选人区间的混合样本该值为 N/A，因此应结合同一报告中清晰问答的角色准确率、候选人覆盖与输出 unknown 的范围判断，避免全标 unknown 获得虚假改进。本轮未执行以上付费命令。
