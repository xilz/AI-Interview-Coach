# Sprint 0 基线

2026-11-26。分支 `main`，HEAD `0daa26f`，开始时工作树干净。交付仅新增三个文档。使用现有 Node v22.15.0 与 backend venv Python 3.10.8。

## 实测

命令从仓库根目录运行。日志重定向仅用于收集结果。后端显式运行全部九个离线模块，外部调用路径由测试中的 mock 覆盖。

| 精确命令 | 结果 | 对 VNext 的影响 |
| --- | --- | --- |
| `node --experimental-strip-types --test frontend-tests/*.test.mjs` | 42/42 通过 | 无阻塞，覆盖存储、历史、Refinement 和工具逻辑。 |
| `./node_modules/.bin/tsc -b` | 通过 | 无阻塞。 |
| `npm run build` | 通过，运行 tsc -b 和 Vite production build | 无阻塞。 |
| `cd backend && DASHSCOPE_API_KEY=offline-test PYTHONDONTWRITEBYTECODE=1 ./venv/bin/python -m unittest test_capability_assessment test_capability_pipeline test_capability_schema test_cors test_performance_optimizations test_qa_grouping test_reconstruction test_source_diagnostics test_upload_transcription` | 共 83，79 通过，3 失败，1 错误，无跳过。四项均来自 AnalysisPipelineTests。 | 阻塞共享分析路径的变更合入与基线签收；可以开始 Sprint 1 契约及模板设计。 |
| `python3 -c 'from pathlib import Path; files = sorted(Path("backend").glob("*.py")); [compile(p.read_bytes(), str(p), "exec") for p in files]; print(len(files), "files compiled")'` | 17 个 Python 文件语法通过 | 无阻塞。 |
| `npm run lint` | 失败，21 errors，0 warnings | 已有 lint 债，新的变更须避免增加错误。如 lint 是合并门槛，需要独立解决。 |
| `python3 evaluation/summarize.py evaluation/template.csv` | 通过，两个评价对象各 10 行，每维有效评分 n=0 | 空模板冒烟，无模型质量结论。 |
| `git diff --check` | 通过 | 无阻塞。 |

跳过 `backend/test_diarization.py`（外部 ASR 结果 HTTP 请求）、`backend/test_qa.py`、`backend/test_speaker_role.py`（直接 DashScope 调用），均未执行模块。语法检查只编译，不执行。无私有数据、录音或转录上传，无外部模型请求。

### 已有失败

| 测试 | 实际失败 |
| --- | --- |
| `test_analysis_prompt_requires_interview_language_and_positive_first_overview` | 取第二次调用时 IndexError。 |
| `test_invalid_analysis_output_is_rejected` | 预期 qa_analysis ValueError，实际未抛。 |
| `test_role_extraction_and_qa_extraction_use_one_call` | 预期两次模型调用，实际一次。 |
| `test_two_analysis_calls_log_stage_and_duration` | 预期摘要“信息有限。”，实际为“缺少可可靠归属的候选人回答，暂不评价。” |

源码显示旧式 fixture 缺少可靠 turns 时 grouping 标记 uncertain 并跳过第二阶段。这能解释本次断言冲突。Sprint 1 修改共享路径前，应以可靠 turns 恢复对第二阶段的测试覆盖，同时独立保留 uncertain 降级验证。审计未修改代码或测试。

Lint 涉及 `App.tsx`、`folderWorkspace.tsx`、`reviewFormatting.ts`、`storage/migrate.ts`，包括显式 any、hooks 规则、Fast Refresh 和无用 catch，原样保留。

## 手动浏览器验收（待执行）

使用隔离测试 profile、固定 origin 和合成 or 明确授权样本。优先以本地 mock 验证浏览器流程，真实供应商另行授权执行。

- [ ] 验证角色与轮次必填、公司/JD 可选，错误文件和可恢复失败显示正确。
- [ ] 模拟上传、确认转录先保存、分析中刷新、分析失败后重试无需重新选文件。
- [ ] 打开 Overall Review、展开正常及归属不确定的 Question Review。验证反馈、状态提示和显示顺序。
- [ ] 生成并切换三个 Refinement 标签，刷新读缓存，验证失败重试以及旧格式降级。
- [ ] 验证 Coach 整场/单题选择、SSE 增量显示、断流行为、刷新恢复与面试间隔离。
- [ ] 验证历史 role 计数、归一化分组、Uncategorized、时间排序、详情直达、刷新及 Origin 隔离。
- [ ] 在隔离环境验证 v1 到 v2、旧 sessionStorage 恢复、多标签 upgrade blocked 提示及重试。
- [ ] 经授权后验证真实 ASR、角色推断、JD 引文、无 JD 通用复盘、Refinement 与 Coach 质量。

## 就绪结论

**Conditionally Ready。** 可开展 Sprint 1 契约和模板细化。共享分析路径合入前确认四项失败的测试预期并恢复回归覆盖。浏览器验收和供应商模型表现仍待验证。开发环境使用本地 API 与 origin 隔离的 IndexedDB，端口变化会切换存储空间。

## Sprint 0.1 复测

Sprint 0 历史结果保留在上文。四项后端失败的 fixture 已更正，现有分析的归属门槛仍适用。新的离线结果为前端 42/42、后端 86/86，TypeScript、生产构建、Python 语法、空模板和 whitespace 检查通过。ESLint 为 12 errors、0 warnings。真实浏览器及供应商验收仍待完成，就绪状态为 **Conditionally Ready**。详见 [Sprint 0.1 稳定性报告](SPRINT_0_1_STABILIZATION.md)。
