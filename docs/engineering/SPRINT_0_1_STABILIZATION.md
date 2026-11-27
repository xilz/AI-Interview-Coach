# Sprint 0.1 — 基线稳定与证据完整性

2026-11-26，`main`，基于 `0daa26f`。开始时工作树已有 Sprint 0 的三个未跟踪文档。本轮沿用既有 PRD 与 15 项决策。角色契约为 Sprint 1 设计提案。

## 四项 AnalysisPipelineTests 的根因与修复

`qa_grouping.prepare_groups` 将无原始 turns 的旧模型格式降为 uncertain，清除供评价使用的 answer。`_analyze_interview` 仅在 inferred 且展示回答非空时调用整体和逐题模型。这是既有归属门槛。四项失败的共同问题是旧或空 fixture，未发现需要放宽生产行为的缺陷。

| 测试 | 原契约与实际根因 | 修复 |
| --- | --- | --- |
| `test_analysis_prompt_requires_interview_language_and_positive_first_overview` | 验证主语言、先肯定有证据的优点以及顺序。空 Q&A 导致无第二调用，索引越界。 | 使用中英文各自的真实 turn 偏移与匹配的逐题输出。 |
| `test_invalid_analysis_output_is_rejected` | 验证逐题模型返回非法 qa_analysis 后的有限重试及失败。空 Q&A 跳过模型，预期异常未抛。 | 提供可评价组并验证两次无效响应后报错，明确断言阶段序列。 |
| `test_role_extraction_and_qa_extraction_use_one_call` | 验证角色与 Q&A 合并提取，再单独调用评价。旧 fixture 仅有问答字符串且不对应转录。 | 使用可对齐源文本的双 turn 组，断言两次调用、归属和原始 turns。 |
| `test_two_analysis_calls_log_stage_and_duration` | 验证阶段、成功和耗时日志，同时原文不进日志。空 Q&A 触发保守结论。 | 使用可评价组与匹配评价，保留日志声明。 |

新增混合组和全不确定组的集成检查。混合组仅把符合条件的回答发给评价模型，全部 uncertain 时只调用提取。响应保留 transcript 与原 turn 偏移。已有能力失败隔离、通用请求失败与有界重试继续覆盖。

## JD 证据完整性

先新增合成复现，再改生产逻辑。初跑 `cd backend && DASHSCOPE_API_KEY=offline-test PYTHONDONTWRITEBYTECODE=1 ./venv/bin/python -m unittest test_capability_pipeline.CapabilityPipelineTests.test_original_candidate_fragments_survive_display_cleanup_and_grouping`，1 项失败。候选人的两段发言被追问隔开，展示文本还清除了填充词，整段字符串匹配导致合法组无法通过 JD 预筛。

`capability_schema.py` 根据原 turn 的 role、quote 和 start 重建来源，检查组内顺序、连续逐字匹配和候选人归属条件。模型收到各组独立 source_fragments，输出仍按现有 V1.2 schema 返回。多个片段可分条引用。伪造、跨 turn 拼接、错组、面试官引用、错误偏移和 uncertain 均不构成有效证据。完整保留候选人的否定和犹豫原话，展示版和 AI 反馈/改写不进入证据路径。引用验证沿用 NFKC/空白归一化及连续子串语义，无法独立确认说话人身份或判断摘引是否语义充分。

兼容路径只对既无 turns 又无 role_status 的旧式输入使用整段原文匹配，且不升级 speaker_verification。原有 `clearly_demonstrated`、`partially_demonstrated`、`insufficient_evidence`、`contradictory_evidence` 与 V1.1 投影保留。测试覆盖新单 turn、包含填充词和否定/不确定语句的多 turn、错偏移、新式 uncertain、伪造和拼接、原文/turns 保留。既有用例继续覆盖错组 ID、旧式无 turns 和失败隔离。

## Lint 分级

- 类型安全共 19 项 no-explicit-any。已用字段缩窄修复 `reviewFormatting.ts` 的 8 项，保留兼容的字符串和对象解析。剩余 `App.tsx` 11 项涉及 API、历史记录、Coach 与 JSX 读取，部分可能放过畸形输入；本轮未重构边界契约。离线测试未观察到相关运行时失败。
- Hooks/state 风险 1 项，`folderWorkspace.tsx:26` 的 history refresh effect 同步置 loading，可能多触发一次渲染。保留当前导航刷新与状态时序，等有浏览器覆盖再调整。
- 可维护性 1 项，移除 `storage/migrate.ts` 中仅原样重抛的外层 catch，内部旧分析 JSON 回退仍适用。无 unused、配置或纯样式报错。未关闭规则或引入压制。余下 12 项不阻塞 Sprint 1 契约设计，lint 仍会以非零状态退出。

## 文件与验证

后端变更为 `backend/capability_schema.py`、`backend/main.py`，回归覆盖变更为 `backend/test_capability_pipeline.py`、`backend/test_performance_optimizations.py`。前端仅改 `src/reviewFormatting.ts`、`src/storage/migrate.ts`。更新原审计与基线并新增本文。PRD 保持既有内容。

| 实际命令 | Sprint 0 → 0.1 |
| --- | --- |
| `node --experimental-strip-types --test frontend-tests/*.test.mjs` | 42/42 → 42/42 |
| `./node_modules/.bin/tsc -b` | 通过 → 通过 |
| `npm run build` | 通过 → 通过 |
| `npm run lint` | 21 errors → 12 errors，0 warnings |
| `cd backend && DASHSCOPE_API_KEY=offline-test PYTHONDONTWRITEBYTECODE=1 ./venv/bin/python -m unittest test_capability_assessment test_capability_pipeline test_capability_schema test_cors test_performance_optimizations test_qa_grouping test_reconstruction test_source_diagnostics test_upload_transcription` | 79/83、3 failures、1 error → 86/86 |
| `python3 -c 'from pathlib import Path; paths = sorted(Path("backend").glob("*.py")); [compile(p.read_bytes(), str(p), "exec") for p in paths]; print(len(paths), "files compiled")'` | 17 文件 → 17 文件通过 |
| `python3 evaluation/summarize.py evaluation/template.csv` | 通过 → 通过，两个对象各 10 空白槽位，每维有效评分 0 |
| `git diff --check` | 通过 → 通过 |

三个联网探索脚本仍未执行，分别为 `test_diarization.py`、`test_qa.py`、`test_speaker_role.py`。检查仅使用 mock、合成输入和空模板。

## Sprint 1 角色能力契约提案

- 稳定 roleId 建议为 `ai_product_manager`、`general_product_manager`、`frontend_developer`、`data_analyst`、`ai_application_developer`。旧展示字符串继续保留，歧义别名由用户确认。每套模板包含 roleId、templateVersion 和固定 competencyId，例如 `frontend.runtime_diagnostics`。改文案可保留 ID，改能力含义应分配新 ID，并记录模板版本。
- 可复用 EvaluationContext 包含 interviewId、来源 revision、roleId 与角色快照、round、可选 company/JD 快照及候选人证据索引。引用包含 interviewId、qaId、turnStart、quoteStart、quoteEnd、quote 和 attribution。用原始转录的 Unicode 字符偏移，片段必须落于已校验 candidate turn。数据层区分原始素材与生成内容，JD 可选。
- `strong` 需要足够、具体且达到模板强表现锚点的来源；`adequate` 需要直接证据支持基本期望；`needs_improvement` 需要可定位的不足或反向证据。每种均需说明据哪条原话适用哪个锚点。 `insufficient_evidence` 表示已评估但来源不足或归属不明，允许引用局限性。 `not_assessed` 表示还未运行或某维被显式跳过，无表现判断。
- 可选 roleAssessment 字段建议包含 schemaVersion、roleId、templateVersion、sourceRevision、生成时间及逐维状态和引用。JD V1.2 继续在原字段保存。单场失败隔离在岗位子任务内，既有通用复盘及 JD 结果保留。历史由用户显式补评，保存前验证 sourceRevision，写入时合并最新记录；对无法建立可靠原始 turns 的历史返回证据不足或重新提取来源，启动失败保留此前成功版本。
- JD 四态回答某条招聘要求是否在本次素材中得到展示。岗位五态回答该角色模板的能力锚点达到何种程度，并表达执行状态。JD 的 partially_demonstrated 可能对应多个岗位状态，contradictory_evidence 也不能脱离模板把它解释为 needs_improvement，旧结果更无法推断 not_assessed。补评应从原话重新判断。

## 验收与就绪

沿用 [Sprint 0 手动验收清单](SPRINT_0_BASELINE.md#手动浏览器验收待执行)。本轮需特别验证同一旧历史的展示格式、导航刷新和 Coach 持久性，以及真实 ASR 多轮引文与角色误归属的表现。使用隔离浏览器和合成样本验证前端流程，真实录音与模型验收另行授权。

**Conditionally Ready。** 离线共享分析回归阻塞已解除。浏览器和供应商质量未验收，lint 入口仍失败。Sprint 1 仅交付契约提案，等待进一步批准。

## 真实录音验收补丁

浏览器报告分析端点 HTTP 500，错误为 `speaker_qa_extraction 输出在 2 次尝试后仍无效：原始对话必须按顺序匹配转录位置`。原 `prepare_groups` 在 quote 非字符串或为空、`type(start) is not int`、`start < end` 或 `transcript[start:start+len(quote)] != quote` 时抛出同一错误。end 从上一组末尾继承，组内随每个 turn 更新。通用 JSON 校验二次失败后，分析端点返回 500；Processing 保留已保存转录并提供 Retry analysis。本次未访问真实转录或原模型响应，无法确定真实触发项。错误偏移、标点差异、重叠或乱序均可导致该错误。

改动前运行 `cd backend && PYTHONDONTWRITEBYTECODE=1 ./venv/bin/python -m unittest test_qa_grouping.GroupingTests.test_recovers_offsets_in_mixed_language_followups`。合成样本含 emoji、中英追问、偏移加一和引用两端多余空白，复现同一异常。改动后通过，并加入重复短句消歧、歧义拒绝、标点差异、虚构引文、重叠、跨组乱序及接口无需模型偏移的验证。

`main.py` 更新提取示例和协议，服务端计算偏移。`qa_grouping.py` 按组和 turn 原顺序进行正向最早、反向最晚精确匹配，两种位置一致才接受未锚定引用。仍支持已有精确匹配的偏移作为锚点，无法匹配的偏移可在唯一解时恢复。只在对齐时移除引用边缘多余空白，保存的 quote 直接对应转录字符区间。内部空白、标点及否定内容均不改写。JD 验证继续使用已对齐的原始候选人发言和偏移，身份保持 unverified。

诊断日志只含类别、零基组/turn 下标、可用的提交偏移、候选偏移、前一结束位置、是否存在子串及位置是否歧义，不记录内容。一条无法对齐的引用仍触发既有两次尝试及失败。独立组可能受前后锚点影响，静默删除无效组会让报告看似完整。若真实样本仍频繁失败，再评估显式不完整状态及服务端稳定 segment ID 的设计。既有 uncertain 组仍保留且不参与评价。

本次执行上表相同的离线回归命令（证据空模板本轮未重跑），结果为后端 **91/91**、前端 **42/42**，TypeScript、生产构建、17 文件语法和 whitespace 检查通过。ESLint 仍为 **12 errors / 0 warnings**。工作文件为 `backend/main.py`、`backend/qa_grouping.py`、`backend/test_qa_grouping.py`、`backend/test_performance_optimizations.py` 及本文。

人工复测时启动或重启已更新的后端，保持原前端 origin 和失败页面，点击 **Retry analysis**。应仅重新请求 `/api/interviews/analyze`，无需再次上传录音或执行 ASR。确认 Review 可打开，原始发言按顺序展示、否定及不确定原话保留，必要时核对 JD 引用对应候选人原话。若再次失败，只提供脱敏类别、组/turn 下标和偏移数值。真实录音验收仍待确认。

## 后续开发顺序

Sprint 0.1 的证据与稳定性决策沿用。Answer Refinement 真实性改进完成工程实现后，Interview Journey V1 优先于岗位和轮次个性化评价。三个阶段的依赖与延后项目以 [VNext PRD 的开发顺序](../product/AFTERVIEW_VNEXT_PRD.md#开发顺序) 为准。
