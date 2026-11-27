# Afterview VNext — Personalized Interview Journey

## 产品定位与目标

Afterview 帮助求职者基于真实面试录音复盘。VNext 的目标是让用户理解一次回答体现了哪些岗位能力、在连续轮次中有哪些有证据的变化，以及下一轮该练习什么。当前已核实的基础包括单场复盘、岗位历史分组、可选 JD 能力分析后端、逐题优化和单场 Coach。VNext 规划与开发顺序见下文，技术基础与差距见[技术审计](../engineering/VNEXT_TECHNICAL_AUDIT.md)。

## 已锁定决策与验收

| # | 需求与验收结果（计划） |
| --- | --- |
| 1 | 评价可区分通用能力、岗位能力、JD 专属能力。JD 缺失时仍可评价前两者。 |
| 2 | 首批覆盖 AI Product Manager、General Product Manager、Frontend Developer、Data Analyst、AI Application Developer。每个岗位有独立、版本化的能力模板。 |
| 3 | 面试轮次是唯一的面试阶段输入。上传无必填 interview type。轮次辅助解释评价期望，证据决定能力状态。 |
| 4 | 历史导航层级为 Target Role → Interview Journey → Interview Record。 |
| 5 | 支持独立面试与 Journey 内面试，二者均可在历史中找到并进入原单场复盘。 |
| 6 | 跨轮分析仅在用户明确请求时生成或更新。访问页面、上传或变更成员均不触发模型。 |
| 7 | 现有记录保留，手动关联 Journey 后仍保有当时的角色、轮次、公司与 JD 快照。 |
| 8 | 岗位能力展示 Strong、Adequate、Needs Improvement、Insufficient Evidence、Not Assessed。达到要求、表现充分和存在明确不足各有可回溯依据。证据无法支持判断时显示 Insufficient Evidence。尚未执行评估时显示 Not Assessed。 |
| 9 | Overall Review 内有独立的岗位能力模块，保留原整体与逐题评价。 |
| 10 | 可从上传流程及现有历史创建 Journey，历史记录可手动加入。 |
| 11 | 点击 Journey 文件夹打开专属 Journey Overview，可进入其中的单场记录。 |
| 12 | Progress Intelligence 输出基于多轮证据的定性变化、持续问题、证据不足和下一轮练习建议。本迭代无分数趋势图。 |
| 13 | AI Coach 明示 This Interview / Entire Journey，由用户选择，引用范围随选择确定。 |
| 14 | 用户可为历史面试按需补做岗位能力评估，刷新后可读，原复盘仍可访问。 |
| 15 | 删除 Journey 后，其面试全部成为独立记录，原复盘、Refinement 和单场对话仍可打开。 |


## 范围与体验

单场 Review 先呈现既有总体反馈，再呈现岗位维度、状态及对应原话。JD 对齐使用记录对应的 JD，缺失时该层无独立评价。轮次仅用于解释关注点，避免把未问过的能力判作不足。Journey Overview 聚合轮次和原复盘入口，展示可追溯到具体面试与原话的定性观察。跨轮输入变化时提示结果过期，保留显式更新入口。Coach 进入整段 Journey 时应标明引用来源，对话按范围恢复。

范围外包括面试类型必填、自动跨轮再生成、分数趋势、模拟面试、云端同步及历史批量改写。

## 开发顺序

1. Sprint 0 与 Sprint 0.1 完成技术审计、基线回归和证据完整性稳定。Answer Refinement 真实性优化已完成工程实现，重新生成、版本预览和 Coach 事实同步暂缓。
2. Interview Journey V1 提前实施。交付岗位目录下独立流程、创建和上传入口、成员管理、删除确认、流程概览及 IndexedDB 无损升级。概览使用已有单场数据。带面试级联删除为显式例外，默认按决策 15 保留面试。
3. 岗位模板、轮次辅助评价、独立模块和历史按需补评安排在 Journey V1 之后。
4. 成员与证据契约稳定后，再实现显式跨轮分析和定性 Progress Intelligence。
5. 最后实现 Coach 范围选择、来源引用及分范围会话恢复。

已锁定的产品决策继续适用。Journey V1 只涉及本地数据组织及管理。
