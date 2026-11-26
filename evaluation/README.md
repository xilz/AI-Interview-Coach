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
