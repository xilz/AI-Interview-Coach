# VNext 技术可行性审计

基线为 `main` 的 `0daa26f`。下列代码均已静态检查，运行证据见 [Sprint 0 基线](SPRINT_0_BASELINE.md)。Journey 和岗位评估扩展属于设计提案。

## 当前前端

- `src/main.tsx` 挂载 React 应用。路由和 Shell 集中在 [App.tsx:31](../../src/App.tsx#L31) 与 [App.tsx:1016](../../src/App.tsx#L1016)，包括首页、上传、处理、历史、面试详情 `/interview/:id` 和回退。组件使用本地 hooks，历史共享读取由 `FolderWorkspace` Context 管理。路由变化和手动重试会刷新列表，并显示 IndexedDB 连接通知。
- [App.tsx:62](../../src/App.tsx#L62) 上传录音并收集必填 role/round、选填 company/JD。选择器现有 AI Product Manager、Software Engineer、Data Analyst、Other。Multipart 仅发文件，浏览器先保存成功转录，再由 Processing 发分析请求。请求合并按 transcript/JD/role/round，失败可从本地转录重试。
- [App.tsx:537](../../src/App.tsx#L537) 的 Overview 读取分析并呈现 Overall Assessment、摘要和 Question Review。 [App.tsx:692](../../src/App.tsx#L692) QuestionCard 展开后展示原回答、反馈、行动建议、例子及 Relevance、Structure、Specificity、Depth、Communication。归属不确定的组有提示并隐藏 Refinement。
- [AnswerReconstruction.tsx:8](../../src/AnswerReconstruction.tsx#L8) 按需生成并分页显示 structuredAnswer、conciseAnswer、revisionReasons。按零基索引、问题、回答组成的 questionId 缓存。旧格式由 `validRefinement` 区分。
- [folderWorkspace.tsx:35](../../src/folderWorkspace.tsx#L35) 以 `/history?role=…` 筛选，按 role trim + lowercase 分组，缺失进入 Uncategorized。记录按 updatedAt 倒序，旧 Folder 仅有数据层能力。
- [App.tsx:892](../../src/App.tsx#L892) CoachBar 消费 SSE，支持整场和单题上下文，按 interviewId 恢复历史，保存 user/assistant turn 和异常状态。无跨面试范围。

## 当前后端与契约

| 入口 | 已核实行为 |
| --- | --- |
| [GET /](../../backend/main.py#L163) | 基础服务响应。 |
| [POST upload](../../backend/main.py#L727) | UploadFile multipart。临时文件、100 MB 限制、PyAV 解码重采样与分段、DashScope ASR，返回 filename/transcript。分段失败由上传接口处理，临时目录随请求清理。 |
| [POST analyze](../../backend/main.py#L802) | dict 输入，非空 transcript，选填字符串 jd/role/round。返回 transcript、speakers、qa_pairs、qa_analysis、整体结论及条件性 capability 字段。 |
| [POST coach](../../backend/main.py#L916) | dict 输入 question/reference/transcript/analysis/history，经校验和裁剪后流式返回。 |
| [POST reconstruct](../../backend/main.py#L1072) | Pydantic ReconstructionRequest 和结构化结果，见 [reconstruction.py:6](../../backend/reconstruction.py#L6)。 |

[main.py:398](../../backend/main.py#L398) 先从转录提取角色和 Q&A，再用可靠分组生成 Overall 与逐题评价。 [qa_grouping.py:15](../../backend/qa_grouping.py#L15) 校验 turn 的逐字片段、原文偏移、顺序和角色，合并显示用候选人回答，保留原 turn 和细分主题。未知归属、无 turn 的旧模型输出等进入 uncertain；这些组不参加通用评价。若无可评价组，直接生成保守摘要。attach_groups 对齐组数并将来源数据并回模型反馈。

## Capability Assessment

- [main.py:657](../../backend/main.py#L657) 为 JD 驱动 V1.2。仅非空 JD 触发，输入 JD/role/round 和通过原文预筛的 Q&A。模型先形成 1–8 项显式 JD 要求再关联能力维度，后端要求 JD 引文出自 JD 原文。未发现固定岗位模板或可脱离 JD 的岗位评估入口。
- [capability_schema.py:48](../../backend/capability_schema.py#L48) 现有状态为 `clearly_demonstrated`、`partially_demonstrated`、`insufficient_evidence`、`contradictory_evidence`。展示类状态要求 supporting，明确展示排除 contradictory，矛盾状态需要 contradictory 且无 supporting，证据不足只可带 limiting 或无引用。[聚合规则](../../backend/capability_schema.py#L101) 由服务端决定，并检查 ID 唯一与覆盖。
- [capability_schema.py:90](../../backend/capability_schema.py#L90) 生成 transcript hash + index 范围的 QA ID，使用 NFKC 与空白归一化；[验证器](../../backend/capability_schema.py#L123) 校验 QA ID、问题一致、引用属回答子串、回答属转录，以及可信 speaker mapping。现流程无可信身份映射，保持 unverified。经验改进须有用户确认引用，未来练习有任务和成功标准。
- [main.py:620](../../backend/main.py#L620) 执行带诊断的有限重试；[main.py:815](../../backend/main.py#L815) 失败隔离，保留通用报告，写 failed 状态及类别。成功回传 V1.2 字段与 legacy projection。前端 `InterviewAnalysis` 容纳这些字段，`persistAnalysis` 保存整个结果。当前 Overview 无独立能力模块。
- `test_capability_assessment.py` 覆盖分支与降级，`test_capability_pipeline.py` 覆盖 mock transport 下的真实 prompt/解析流程，`test_capability_schema.py` 覆盖契约与来源规则，另有 source diagnostics 套件及 TS fixture contract。可复用来源、诊断、schema 校验模式、失败隔离与持久化入口。岗位五态需单独定义语义并复用这些校验；旧四态不能无损转换。

## AI 上下文

| 模型阶段 | 实际输入与缺项 |
| --- | --- |
| ASR | 分段录音。上传元数据留在前端记录。 |
| Q&A 提取 | 原始转录和由其推断的主语言。输出推断角色及 turns。无 role、company、JD、round 或既有生成内容。 |
| 通用整体/逐题 | 主语言及 inferred 且非空的问答，归属状态在调用前用于筛选。无全场原始 transcript、职位、公司、JD、轮次、旧反馈或 Refinement。 |
| JD Capability | role、round、JD 与预筛 Q&A，服务端用 transcript 验证来源。无 company 或旧评审和优化。输入中的 unverified 表示身份未验证。 |
| Answer Refinement | 选中 question/answer、role、JD、逐题 detail 序列化 feedback、questionId。前端反馈 JSON 可能包含已有评价以及 turns 和 role_status；uncertain 主要由 UI 限制。无整场 transcript、company、round、先前 Refinement。 |
| Coach | 整场发送 transcript + 逐题分析，单题发送题目、回答及对应反馈而省略全场 transcript。[前端](../../src/App.tsx#L908) 和[后端](../../backend/main.py#L874) 裁剪历史/分析；uncertain 项清除候选人回答。当前无 role、company、JD、round、V1.2 能力结果、整场结论或 Refined Answers 专用注入。近期对话可含用户输入与模型输出。 |

转录和精确匹配的 turns 是录音的 ASR 来源，仍可能有识别误差。角色和问题概括是推断。候选人是否经历过某事不能仅由文字匹配证明。反馈、改写、示例和 Coach 内容均标记为模型生成，未来不得当作岗位或跨轮证据。

## IndexedDB 与 Journey 提案

[db.ts:4](../../src/storage/db.ts#L4) 的 `ai-interview-coach` v2 按 origin 隔离。三 store 均以 id 为主键，interviews 有 folderId 索引，coachMessages 有 interviewId 索引，folders 无二级索引。 [types.ts:27](../../src/storage/types.ts#L27) 的 Interview 保存 role、company、round、选填 JD、filename、transcript、analysis、status/error、时间戳、选填 folderId 与 reconstructions。录音不长期保存。Coach 独立存表，Refinement 保存在 interview 中。v2 upgrade 只增补结构，有 blocked、blocking 和 terminated 处理。[migrate.ts:11](../../src/storage/migrate.ts#L11) 单独迁移 legacy sessionStorage，使用标记与稳定 ID，并保护现有已分析记录。

- 下一版本只增加 `journeys` store 与稀疏 `interviews.journeyId` 索引。Journey 最小字段为 id、name、稳定 roleKey、创建/更新时间和 revision。缺失 journeyId 视为独立记录。保留旧 folderId 和 stores，不将 folder 自动映射为 Journey。
- 每条记录原 role/company/round/JD 继续作为历史快照。补评保存模板版本、使用的角色与 JD 快照或可复现引用，移动不能改写这些信息。跨岗位关联规则需明确，建议首版限制同角色，并对无角色旧记录提供显式角色选择。
- 仿 [db.ts:115](../../src/storage/db.ts#L115) 在一个跨 store 事务验证成员与 Journey，创建并关联、移动时同时更新新旧 revision，删除时先解绑再删除。普通报告写入保留当前关联。各写入从事务内最新记录合并，避免当前更新路径的整记录 put 覆盖并发保存的 Refinement 或补评。删除单场时也更新所属 Journey revision。
- 跨轮分析缓存按 Journey、成员/证据版本、模板与 prompt 版本记录。成员变化或评估输入变化标记旧结果过期，显式操作才重算。请求完成时比较版本，防止并发旧结果覆盖新范围。Coach 未来分范围存取，旧 interviewId 消息沿用单场范围。

## 评估工具

[evaluation/README.md](../../evaluation/README.md) 描述约十题各独立评 Feedback 和 Answer Refinement，Accuracy、Groundedness、Actionability、Readability、Personalization 各 1–5，可留空并标原因。 `export-selected.js` 支持指定一条记录和明确题号的只读 CSV，`summarize.py` 拒绝越界/重复，按对象表列均值、n、低分数、标签频次。仅运行空白模板汇总。后续可用独立评估对象检验岗位模板覆盖与五态准确性、JD 引文对齐、跨轮引用与无证据时的克制；记录轮次与模板版本，保留失败样本并按对象分别统计。

## 风险、依赖和待定

- 当前 JD 以整个显示 answer 匹配 transcript；多段拼接或填充词清理可排除真实来源。Sprint 1 走已校验的候选人 turn 引文，兼容旧记录时保守标证据不足。应验证转录错误和归属不确定的样本。
- 四项后端断言冲突集中于无可靠 turns 的输入，先验证可靠与不可靠两条回归路径。真实浏览器兼容、模型质量尚未验收。
- Sprint 1 的角色 ID、能力维度 ID 和来源契约是跨轮比较的依赖。Sprint 2 成员事务和版本机制先于 Sprint 3 计算与 Sprint 4 Coach。
- 待定包括模板维度与阈值、历史别名确认策略、空 Journey 的命名与成员约束、整 Journey 上下文预算及 Coach 会话归档语义。README 路由/API 列表及 evaluation 示例 URL 有维护漂移，真实详情路由以源码为准。

## Sprint 1 最小实现建议

1. 在 `capability_schema.py` 复用证据结构、规范化、引用检查，加入岗位五态结果契约。按需新增一份版本化角色模板表，使用稳定 roleId 与 dimensionId。保留旧 role 文本和 JD V1.2 输出。五态中 Needs Improvement 须有明确不足证据，未运行由应用解释为 Not Assessed，模型遇到证据缺口输出 Insufficient Evidence。
2. 在 `main.py` 复用能力调用和有限重试，在正常分析加选填岗位结果，并提供独立历史补评入口。输入角色、轮次、原转录和已保存来源；需要校验旧客户端提供的原话与归属。输出独立带版本的 role assessment 字段及完成/失败状态。模板由服务端决定，prompt 将元数据当情境、引用当证据，禁止把 JD 或建议当作经历。无 JD 时也运行岗位层，通用分析和现有 JD 失败隔离各自保留。
3. 修改 `App.tsx` 的五岗位选项和 Overall Review 独立模块，呈现维度、状态和原话定位，旧记录提供显式补评、失败重试和证据不足显示。更新 `storage/types.ts`，用 `storage/db.ts` 的事务对最新记录做定向保存。旧记录无新字段可直接打开，无法可靠映射的 role 由用户明确选择用于补评。
4. 在现有 capability、grouping、storage/markup 测试中覆盖五角色、无 JD、JD 合并与失败隔离、五态边界、伪造/跨记录引用、uncertain、历史无 turns、并发保存和刷新。浏览器验收新旧复盘、显式补评、失败重试及原始反馈保留。交付门槛为新评估可使用一段可追溯原话，充分/不足判断与证据一致，旧记录可直接打开且无需迁移。

## Sprint 0.1 更新

上文的整段 display answer 来源匹配描述对应 Sprint 0 快照。Sprint 0.1 已将 JD 能力来源改为按 Q&A 组收集经偏移校验的原始候选人 turns。组内可引用多条证据，每条引用限于单个 turn。旧式无 turns 且无 role_status 的输入保留原文整段匹配回退，仍为 unverified。对新结构，显式 uncertain、空 turns 和无效偏移均不可作为来源。原始转录、turns、显示文本、四态契约、IndexedDB v2 与旧报告均沿用原格式。

Sprint 1 推荐复用此证据路径；具体角色契约、历史补评与失败隔离见 [Sprint 0.1 报告](SPRINT_0_1_STABILIZATION.md)。共享分析路径现有离线回归已通过，剩余前端 lint 与手动验收见该报告。

## Interview Journey V1 顺序与实现更新

Journey V1 提前于岗位和轮次个性化评价。跨轮分析仍依赖岗位与证据契约，Journey-aware Coach 保留为后续工作。Answer Refinement 已完成真实性工程改进，现在只向模型传递当前问答、岗位与 JD；反馈示例已移出模型上下文。重新生成、版本预览和 Coach 事实同步暂缓。

IndexedDB v3 增加 `journeys` 和稀疏 `interviews.journeyId` 索引。岗位目录沿用原有角色键，由历史面试和空流程共同确定可见目录。旧 Folder、Coach 和面试内容保持原样。Journey 存储稳定 ID、名称、岗位显示值及归一化键、公司、默认 JD、时间戳和 revision。新上传成功转录后写入当场快照和关联，处理页按面试 ID 从库中恢复。移动、解绑及删除以跨 store 事务完成。显式级联删除核对流程 revision 后，原子删除成员、内嵌 Refinement 和 Coach 消息。
