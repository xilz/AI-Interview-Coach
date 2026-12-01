import json
import sys
import unittest
import asyncio
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from starlette.requests import Request

sys.path.insert(0, str(Path(__file__).resolve().parent))
import main


def grounded_extraction(question, answer):
    transcript = f"{question}\n{answer}"
    turns = [
        {"role": "interviewer", "quote": question, "start": 0},
        {"role": "candidate", "quote": answer, "start": len(question) + 1},
    ]
    pair = {"question": question, "answer": answer, "role_status": "inferred", "turns": turns, "subtopics": []}
    return transcript, {"speakers": {"Speaker 0": "interviewer", "Speaker 1": "candidate"}, "qa_pairs": [pair]}


class AnalysisPipelineTests(unittest.TestCase):
    def setUp(self):
        protocol = patch.dict(main.os.environ, {"QA_EXTRACTION_PROTOCOL": "legacy"})
        protocol.start()
        self.addCleanup(protocol.stop)

    def test_extraction_result_requires_string_question_and_answer(self):
        valid = {"speakers": {"Speaker 0": "interviewer"}, "qa_pairs": [{"question": "Q", "answer": "A"}]}
        self.assertEqual(main._validate_extraction_result(valid)["qa_pairs"], valid["qa_pairs"])
        for pair, expected in [
            ({"answer": "A"}, "question 必须是字符串"),
            ({"question": "Q"}, "answer 必须是字符串"),
            ({"question": None, "answer": "A"}, "question 必须是字符串"),
            ({"question": "Q", "answer": None}, "answer 必须是字符串"),
            ({"question": 11, "answer": "A"}, "question 必须是字符串"),
            ({"question": "Q", "answer": ["A"]}, "answer 必须是字符串"),
        ]:
            with self.subTest(pair=pair), self.assertRaisesRegex(ValueError, expected):
                main._validate_extraction_result({"speakers": {"Speaker 0": "interviewer"}, "qa_pairs": [pair]})

    def test_extract_json_accepts_fenced_json_and_reports_truncation(self):
        payload = {"qa_pairs": [{"question": "Q", "answer": "A"}]}
        self.assertEqual(main.extract_json("```json\n" + json.dumps(payload) + "\n```"), payload)
        with self.assertRaisesRegex(ValueError, "JSON 输出不完整.*截断"):
            main.extract_json('{"qa_pairs": [{"question": "Q", "answer": "A"}')

    def test_validated_json_retries_once_then_returns_the_valid_full_result(self):
        valid = {"speakers": {"Speaker 0": "interviewer"}, "qa_pairs": [{"question": "Q", "answer": "A"}]}
        with patch.object(main, "call_llm", side_effect=['{"speakers": {}, "qa_pairs": []}', json.dumps(valid)]) as call:
            result = main._call_validated_json("prompt", "speaker_qa_extraction", main._validate_extraction_result)
        self.assertEqual(result, valid)
        self.assertEqual(call.call_count, 2)
        self.assertTrue(all(item.kwargs["json_mode"] for item in call.call_args_list))
        self.assertIn("重新完整生成", call.call_args_list[1].args[0])

    def test_validated_json_retry_count_is_bounded(self):
        invalid = json.dumps({"speakers": {}, "qa_pairs": []})
        with patch.object(main, "call_llm", return_value=invalid) as call:
            with self.assertRaisesRegex(ValueError, "2 次尝试后仍无效"):
                main._call_validated_json("prompt", "speaker_qa_extraction", main._validate_extraction_result)
        self.assertEqual(call.call_count, 2)

    def test_source_retry_reports_positions_without_echoing_failed_quote(self):
        transcript, extraction = grounded_extraction("Did you configure it?", "I did not configure it.")
        invalid = json.loads(json.dumps(extraction))
        invalid['qa_pairs'][0]['turns'][1]['quote'] = 'MODEL_ONLY_PRIVATE_MARKER'
        with patch.object(main, 'call_llm', side_effect=[json.dumps(invalid), json.dumps(extraction)]) as call:
            result = main._call_validated_json(
                'extraction prompt', 'speaker_qa_extraction',
                lambda value: main.prepare_groups(main._validate_extraction_result(value), transcript),
            )
        self.assertEqual(call.call_count, 2)
        retry_prompt = call.call_args_list[1].args[0]
        self.assertIn('category=missing_text group=0 turn=1 candidate_count=0', retry_prompt)
        self.assertNotIn('MODEL_ONLY_PRIVATE_MARKER', retry_prompt)
        self.assertEqual(result['qa_pairs'][0]['answer'], 'I did not configure it.')

    def test_primary_language_uses_dominant_transcript_script(self):
        self.assertEqual(main._detect_primary_language("我负责产品设计，使用 Python 做数据分析"), "Chinese")
        self.assertEqual(main._detect_primary_language("I designed the product and analyzed user feedback"), "English")
        self.assertEqual(main._detect_primary_language("123 !!!"), None)

    def test_analysis_prompt_requires_interview_language_and_positive_first_overview(self):
        for question, answer, expected in [
            ("你做了什么？", "我负责分析用户需求，并提出方案。", "本次面试的主要语言是 Chinese"),
            ("What did you do?", "I analyzed user needs and proposed a solution.", "本次面试的主要语言是 English"),
        ]:
            transcript, extraction = grounded_extraction(question, answer)
            evaluated = {"qa_analysis": [{"question": question, "answer": answer}]}
            with self.subTest(expected=expected), patch.object(
                main, "call_llm", side_effect=[json.dumps(extraction), json.dumps(evaluated)]
            ) as call:
                main.analyze_interview(transcript)
            prompt = call.call_args_list[1].args[0]
            self.assertIn(expected, prompt)
            self.assertIn("先提及 1–2 个有具体证据的跨题优点", prompt)
            self.assertIn("严格按顺序", prompt)
            self.assertIn("每一项都必须同时包含 question 和 answer", call.call_args_list[0].args[0])

    def test_analysis_metadata_changes_only_the_evaluation_prompt(self):
        question, answer = "How does React state work?", "State stores values across renders."
        transcript, extraction = grounded_extraction(question, answer)
        evaluated = {"qa_analysis": [{"question": question, "answer": answer}]}
        baseline_extraction = None
        for metadata in (
            {},
            {"round": "Unknown"},
            {"role": "Frontend Developer", "round": "Round 1"},
            {"role": "Frontend Developer", "round": "Round 2"},
            {"role": "Custom Research Lead", "round": "Round 4",
             "jd": "Requires payroll experience", "company": "Example Co"},
        ):
            with self.subTest(metadata=metadata), patch.object(
                main, "call_llm", side_effect=[json.dumps(extraction), json.dumps(evaluated)]
            ) as call, patch.object(main, "analyze_capabilities", return_value=[]) as capability:
                result = asyncio.run(main.analyze_transcript({"transcript": transcript, **metadata}))
            self.assertEqual(result["qa_analysis"][0]["answer"], answer)
            self.assertEqual([item.kwargs["stage"] for item in call.call_args_list],
                             ["speaker_qa_extraction", "overall_question_analysis"])
            self.assertEqual(capability.call_count, int("jd" in metadata))
            extraction_prompt, evaluation_prompt = [item.args[0] for item in call.call_args_list]
            if baseline_extraction is None:
                baseline_extraction = extraction_prompt
            self.assertEqual(extraction_prompt, baseline_extraction)
            context = evaluation_prompt.split("元数据 JSON：", 1)[1].splitlines()[0]
            self.assertEqual(json.loads(context), metadata)
            self.assertIn("发生冲突时以实际问答为准", evaluation_prompt)
            self.assertIn("不得因本场未考察的能力扣分", evaluation_prompt)
            self.assertIn("不得仅因轮次更高而降低评价", evaluation_prompt)

    def test_role_extraction_and_qa_extraction_use_one_call(self):
        transcript, extraction = grounded_extraction("介绍一下自己", "我做过一个项目。")
        evaluated = {"qa_analysis": [{"question": "介绍一下自己", "answer": "我做过一个项目。"}]}
        with patch.object(main, "call_llm", side_effect=[json.dumps(extraction), json.dumps(evaluated)]) as call:
            result = main.analyze_interview(transcript)

        self.assertEqual(call.call_count, 2)
        self.assertEqual(result["speakers"], extraction["speakers"])
        self.assertEqual(result["qa_pairs"][0]["turns"], extraction["qa_pairs"][0]["turns"])
        self.assertEqual(result["qa_pairs"][0]["role_status"], "inferred")
        self.assertEqual(len(result["qa_analysis"]), 1)
        self.assertEqual(result["qa_analysis"][0]["question"], "介绍一下自己")
        self.assertEqual(result["overall_assessment"], "Good")

    def test_invalid_combined_extraction_fails_before_evaluation_call(self):
        with patch.object(main, "call_llm", return_value=json.dumps({"speakers": {}, "qa_pairs": []})) as call:
            with self.assertRaisesRegex(ValueError, "speakers"):
                main.analyze_interview("面试转录")
        self.assertEqual(call.call_count, 2)

    def test_invalid_analysis_output_is_rejected(self):
        transcript, extraction = grounded_extraction("Q", "A")
        invalid = json.dumps({"qa_analysis": "invalid"})
        with patch.object(main, "call_llm", side_effect=[json.dumps(extraction), invalid, invalid]) as call:
            with self.assertRaisesRegex(ValueError, "qa_analysis"):
                main.analyze_interview(transcript)
        self.assertEqual([item.kwargs["stage"] for item in call.call_args_list],
                         ["speaker_qa_extraction", "overall_question_analysis", "overall_question_analysis"])

    def test_evaluation_skips_uncertain_groups_and_preserves_sources(self):
        transcript, extraction = grounded_extraction("Known question?", "Known answer.")
        uncertain_quote = "Ambiguous words."
        uncertain_turn = {"role": "unknown", "quote": uncertain_quote, "start": len(transcript) + 1}
        transcript += "\n" + uncertain_quote
        known = extraction["qa_pairs"][0]
        uncertain = {"question": "Ambiguous", "answer": uncertain_quote, "role_status": "inferred", "turns": [uncertain_turn]}
        for mixed in (True, False):
            with self.subTest(mixed=mixed):
                extraction["qa_pairs"] = [known, uncertain] if mixed else [uncertain]
                evaluated = {"qa_analysis": [{"question": known["question"], "answer": known["answer"]}]}
                replies = [json.dumps(extraction), json.dumps(evaluated)] if mixed else [json.dumps(extraction)]
                with patch.object(main, "call_llm", side_effect=replies) as call:
                    result = asyncio.run(main.analyze_transcript({"transcript": transcript}))
                self.assertEqual(result["transcript"], transcript)
                self.assertEqual(result["qa_pairs"][-1]["turns"], [uncertain_turn])
                self.assertEqual(result["qa_analysis"][-1]["role_status"], "uncertain")
                self.assertEqual(result["qa_analysis"][-1]["answer"], "")
                self.assertEqual(call.call_count, 2 if mixed else 1)
                if mixed:
                    prompt = call.call_args_list[1].args[0]
                    self.assertIn(known["answer"], prompt)
                    self.assertNotIn(uncertain_quote, prompt)
                else:
                    self.assertIn("暂不评价", result["overall_summary"])
                    self.assertEqual(result["overall_assessment"], "Not Assessed")

    def test_unlabeled_vite_followups_and_hooks_reach_evaluation(self):
        dialogues = [
            ("你之前使用过哪些前端构建工具？", "我之前主要使用 Vite，也了解 Webpack。"),
            ("为什么选择 Vite？", "因为它的开发服务器启动速度比较快，开发体验也比较好。"),
            ("你有自己配置过代码分割吗？", "没有，我之前主要使用默认配置。"),
            ("那你了解 React Hooks 吗？", "了解，我经常使用 useState 和 useEffect。"),
        ]
        transcript = "\n".join(line for dialogue in dialogues for line in dialogue)
        groups = []
        for topic, dialogue_group in [("Vite 使用、选型和配置", dialogues[:3]), ("React Hooks", dialogues[3:])]:
            groups.append({"question": topic, "answer": "", "role_status": "inferred", "turns": [
                {"role": role, "quote": line}
                for dialogue in dialogue_group
                for role, line in zip(("interviewer", "candidate"), dialogue)
            ]})
        # The unlabeled speaker map says nothing about turn-level semantic inference.
        groups[1].pop("role_status")
        extraction = {"speakers": {"unlabeled": "unknown"}, "qa_pairs": groups}
        evaluation = {"qa_analysis": [{"question": group["question"], "answer": ""} for group in groups]}
        with patch.object(main, "call_llm", side_effect=[json.dumps(extraction), json.dumps(evaluation)]) as call:
            result = asyncio.run(main.analyze_transcript({"transcript": transcript}))
        self.assertEqual(result["transcript"], transcript)
        self.assertEqual([item.kwargs["stage"] for item in call.call_args_list],
                         ["speaker_qa_extraction", "overall_question_analysis"])
        first, second = result["qa_analysis"]
        self.assertEqual([first["role_status"], second["role_status"]], ["inferred", "inferred"])
        self.assertEqual([len(first["turns"]), len(second["turns"])], [6, 2])
        self.assertIn(dialogues[2][1], first["answer"])
        self.assertIn(dialogues[3][1], second["answer"])
        evaluator_prompt = call.call_args_list[1].args[0]
        for _, answer in dialogues:
            self.assertIn(answer, evaluator_prompt)
        for group in result["qa_pairs"]:
            for turn in group["turns"]:
                self.assertTrue(transcript.startswith(turn["quote"], turn["start"]))

    def test_endpoint_aligns_extraction_without_model_offsets(self):
        question, answer = "Have you used it?", "No, I haven't."
        transcript, extraction = grounded_extraction(question, answer)
        extraction["qa_pairs"][0]["turns"][0].pop("start")
        extraction["qa_pairs"][0]["turns"][1]["start"] = 0
        evaluated = {"qa_analysis": [{"question": question, "answer": answer}]}
        with patch.object(main, "call_llm", side_effect=[json.dumps(extraction), json.dumps(evaluated)]) as call:
            result = asyncio.run(main.analyze_transcript({"transcript": transcript}))
        self.assertEqual(result["transcript"], transcript)
        self.assertEqual(result["qa_analysis"][0]["answer"], answer)
        self.assertEqual(result["qa_pairs"][0]["turns"][1]["start"], transcript.index(answer))
        self.assertEqual([item.kwargs["stage"] for item in call.call_args_list],
                         ["speaker_qa_extraction", "overall_question_analysis"])

    def test_analysis_rejects_blank_transcript_without_running_model(self):
        response = asyncio.run(main.analyze_transcript({"transcript": " \n "}))
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.body, b'{"error":"transcript is required"}')

    def test_analysis_failure_returns_error_for_frontend_retry(self):
        with patch.object(main, "analyze_interview", side_effect=ValueError("invalid model JSON")):
            response = asyncio.run(main.analyze_transcript({"transcript": "valid saved transcript"}))
        self.assertEqual(response.status_code, 500)
        self.assertIn("invalid model JSON", response.body.decode())

    def test_two_analysis_calls_log_stage_and_duration(self):
        transcript, extraction = grounded_extraction("mock interview transcript?", "A practical answer.")
        analysis = {"qa_analysis": [{"question": "mock interview transcript?", "answer": "A practical answer."}],
                    "overall_summary": "信息有限。"}

        def response(payload):
            message = SimpleNamespace(content=json.dumps(payload, ensure_ascii=False))
            choice = SimpleNamespace(message=message)
            return SimpleNamespace(status_code=200, output=SimpleNamespace(choices=[choice]))

        with patch.object(main.dashscope.Generation, "call", side_effect=[response(extraction), response(analysis)]), self.assertLogs(main.logger, level="INFO") as captured:
            result = main.analyze_interview(transcript)

        self.assertEqual(result["overall_summary"], "信息有限。")
        logs = "\n".join(captured.output)
        self.assertIn("LLM stage=speaker_qa_extraction model=qwen-plus status=success duration_ms=", logs)
        self.assertIn("LLM stage=overall_question_analysis model=qwen-plus status=success duration_ms=", logs)
        self.assertNotIn("mock interview transcript", logs)

    def test_new_structured_feedback_and_overall_fields_are_preserved(self):
        result = main._validate_qa_analysis({
            "overall_assessment": "Excellent",
            "overall_summary": "多个回答都给出了具体行动和结果。",
            "overall_summary_points": [
                {"title": "表达结构", "detail": "多个回答都先给出结论。"},
                {"title": "表达结构", "detail": "多个回答都先给出结论。"},
                {"title": "结果", "detail": "多个回答都补充了实际结果。"},
            ],
            "qa_analysis": [{
                "question": "Q", "answer": "A", "overall_assessment": "Good",
                "summary": "本题点评。",
                "strengths": [{"point": "亮点", "evidence": "回答中的证据。"}],
                "improvements": [{"issue": "问题", "evidence": "对应内容。", "next_step": "具体行动。"}],
                "dimensions": {"Relevance": {"assessment": "Good", "explanation": "相关。"}},
            }],
        })
        self.assertEqual(result["overall_assessment"], "Excellent")
        self.assertEqual(result["overall_summary"], "多个回答都给出了具体行动和结果。")
        self.assertEqual(len(result["overall_summary_points"]), 2)
        self.assertEqual(result["overall_summary_points"][0]["title"], "表达结构")
        self.assertEqual(result["qa_analysis"][0]["strengths"][0]["evidence"], "回答中的证据。")
        self.assertEqual(result["qa_analysis"][0]["improvements"][0]["next_step"], "具体行动。")

    def test_grounded_reference_example_is_optional_and_preserved(self):
        result = main._validate_qa_analysis({
            "qa_analysis": [{
                "question": "Q", "answer": "A",
                "improvements": [{
                    "issue": "问题", "evidence": "回答依据", "next_step": "补充实际结果",
                    "example": "I achieved [replace with your actual result].",
                }],
            }],
        })
        self.assertEqual(
            result["qa_analysis"][0]["improvements"][0]["example"],
            "I achieved [replace with your actual result].",
        )

    def test_new_structured_improvement_does_not_duplicate_legacy_alias(self):
        next_step = "下一次先说明目标，再给出实际结果。"
        item = main._validate_qa_analysis({"qa_analysis": [{
            "question": "Q", "answer": "A",
            "improvements": [{"issue": "结果不足", "evidence": "没有提到结果", "next_step": next_step}],
            "suggested_improvement": next_step,
        }]})["qa_analysis"][0]
        self.assertEqual(len(item["improvements"]), 1)
        self.assertNotIn("suggested_improvement", item)

    def test_legacy_summary_stays_one_point_and_empty_summary_has_no_points(self):
        legacy = main._validate_qa_analysis({"overall_summary": "旧记录整体总结。", "qa_analysis": []})
        self.assertEqual(legacy["overall_summary_points"], [{"title": "", "detail": "旧记录整体总结。"}])
        empty = main._validate_qa_analysis({"overall_summary_points": [], "qa_analysis": []})
        self.assertEqual(empty["overall_summary_points"], [])

    def test_legacy_feedback_fields_are_normalized_for_old_records(self):
        result = main._validate_qa_analysis({
            "qa_analysis": [{
                "question": "Q", "answer": "A", "overall_assessment": "Needs Improvement",
                "analysis": "旧版点评", "strengths": ["旧版优点"],
                "areas_to_improve": ["旧版不足"], "suggested_improvement": "旧版建议",
            }],
        })
        item = result["qa_analysis"][0]
        self.assertEqual(result["overall_assessment"], "Needs Improvement")
        self.assertEqual(item["summary"], "旧版点评")
        self.assertEqual(item["strengths"], [{"point": "旧版优点", "evidence": ""}])
        self.assertEqual(item["improvements"], [{"issue": "旧版不足", "evidence": "", "next_step": "旧版建议"}])

    def test_invalid_overall_rating_uses_legacy_rating_rule(self):
        result = main._validate_qa_analysis({
            "overall_assessment": {"unexpected": True},
            "qa_analysis": [
                {"question": "Q1", "answer": "A1", "overall_assessment": "Excellent"},
                {"question": "Q2", "answer": "A2", "overall_assessment": "Needs Improvement"},
            ],
        })
        self.assertEqual(result["overall_assessment"], "Needs Improvement")
        self.assertEqual(result["overall_summary"], "")

    def test_empty_qa_and_empty_feedback_arrays_are_valid(self):
        empty = main._validate_qa_analysis({"qa_analysis": []})
        self.assertEqual(empty["overall_assessment"], "Good")
        self.assertEqual(empty["qa_analysis"], [])

        item = main._validate_qa_analysis({"qa_analysis": [{
            "question": "Q", "answer": "A", "strengths": [], "improvements": [],
        }]})["qa_analysis"][0]
        self.assertEqual(item["strengths"], [])
        self.assertEqual(item["improvements"], [])


class CoachContextTests(unittest.TestCase):
    def test_coach_metadata_reaches_whole_and_focused_prompts(self):
        delta = SimpleNamespace(status_code=200, output=SimpleNamespace(choices=[]))
        metadata = {"role": "Custom Role", "jd": "Review performance", "round": "Round 3"}
        for focused in (False, True):
            with self.subTest(focused=focused):
                turn = {"role": "user", "content": "Earlier question"}
                payload = {**metadata, "question": "How can I improve?", "history": [turn],
                           "transcript": "" if focused else "What did you do? I ran a test.",
                           "reference": "Question 1" if focused else "",
                           "analysis": {"reference_detail": {"question": "What did you do?", "answer": "I ran a test."}}}
                (_, _body), call = self.run_coach(payload, delta)
                call.assert_called_once()
                messages = call.call_args.kwargs["messages"]
                context = messages[0]["content"].split("元数据 JSON：", 1)[1].splitlines()[0]
                self.assertEqual(json.loads(context), metadata)
                self.assertEqual(messages[1], turn)

    def run_coach(self, payload, model_call):
        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
            "method": "POST", "scheme": "http", "path": "/api/interviews/coach",
            "raw_path": b"/api/interviews/coach", "query_string": b"", "headers": [],
            "client": ("test", 123), "server": ("test", 80),
        }
        request = Request(scope)

        async def consume():
            response = await main.interview_coach(payload, request)
            chunks = []
            async for chunk in response.body_iterator:
                chunks.append(chunk)
            return response, b"".join(chunk if isinstance(chunk, bytes) else chunk.encode() for chunk in chunks)

        with patch.object(main.dashscope.Generation, "call", return_value=iter([model_call])) as call:
            result = asyncio.run(consume())
        return result, call

    def test_whole_coach_does_not_receive_raw_unreliable_candidate_evidence(self):
        delta = SimpleNamespace(status_code=200, output=SimpleNamespace(choices=[]))
        payload = {
            "question": "How can I improve?", "transcript": "UNCERTAIN_EVIDENCE PRIVATE_RAW VERIFIED_ANSWER",
            "analysis": {"qa_analysis": [
                {"question": "Question A", "answer": "UNCERTAIN_EVIDENCE", "role_status": "uncertain"},
                {"question": "Question B", "answer": "VERIFIED_ANSWER", "role_status": "inferred"},
            ]},
        }
        (_, _), model = self.run_coach(payload, delta)
        prompt = model.call_args.kwargs["messages"][0]["content"]
        self.assertIn("VERIFIED_ANSWER", prompt)
        self.assertNotIn("UNCERTAIN_EVIDENCE", prompt)
        self.assertNotIn("PRIVATE_RAW", prompt)

    def test_scoped_coach_works_without_transcript_and_omits_old_chat_evidence(self):
        delta = SimpleNamespace(status_code=200, output=SimpleNamespace(choices=[]))
        payload = {
            "question": "What can I improve?",
            "history": [{"role": "assistant", "content": "EXCLUDED_OLD_CONTEXT"}],
            "analysis": {"analysis_scope_limited": True,
                         "qa_analysis": [{"question": "Q", "answer": "SAFE_ONLY", "role_status": "inferred"}]},
        }
        (response, _), model = self.run_coach(payload, delta)
        self.assertEqual(response.status_code, 200)
        messages = model.call_args.kwargs["messages"]
        self.assertIn("SAFE_ONLY", messages[0]["content"])
        self.assertEqual(len(messages), 2)

    def test_compact_context_drops_duplicate_transcript_and_raw_qa_pairs(self):
        analysis = {
            "transcript": "duplicate transcript",
            "speakers": {"Speaker 0": "interviewer"},
            "qa_pairs": [{"question": "raw duplicate", "answer": "raw duplicate"}],
            "qa_analysis": [{"question": "Q", "answer": "A", "analysis": "feedback", "unused": "drop"}],
        }
        result = main._compact_coach_analysis(analysis, "")
        self.assertEqual(result, {"qa_analysis": [{"question": "Q", "answer": "A", "analysis": "feedback"}]})

    def test_question_context_contains_only_the_selected_question(self):
        selected = {"question": "Q2", "answer": "A2", "analysis": "feedback 2"}
        result = main._compact_coach_analysis({"reference_detail": selected}, "Question 2")
        self.assertEqual(result, selected)

    def test_history_is_bounded_by_total_characters_and_keeps_recent_messages(self):
        history = [
            {"role": "user", "content": "old" * 2000},
            {"role": "assistant", "content": "recent" * 2000},
        ]
        result = main._trim_coach_history(history)
        self.assertLessEqual(sum(len(message["content"]) for message in result), main.COACH_HISTORY_MAX_CHARS)
        self.assertEqual(result[-1]["role"], "assistant")

    def test_whole_interview_prompt_contains_transcript_once_and_streams_once(self):
        delta = SimpleNamespace(
            status_code=200,
            output=SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="ok"))]),
        )
        payload = {
            "question": "整体有什么建议？", "reference": "", "history": [],
            "transcript": "RAW_TRANSCRIPT_ONCE",
            "analysis": {
                "transcript": "DUPLICATE_TRANSCRIPT_SHOULD_NOT_APPEAR",
                "qa_pairs": [{"question": "RAW_QA_SHOULD_NOT_APPEAR", "answer": "raw"}],
                "qa_analysis": [{"question": "Q", "answer": "A", "analysis": "feedback"}],
            },
        }
        with self.assertLogs(main.logger, level="INFO") as captured:
            (response, body), call = self.run_coach(payload, delta)
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"event: delta", body)
        self.assertIn(b"event: done", body)
        self.assertEqual(call.call_count, 1)
        self.assertEqual(call.call_args.kwargs["model"], "qwen-plus")
        prompt = call.call_args.kwargs["messages"][0]["content"]
        self.assertEqual(prompt.count("RAW_TRANSCRIPT_ONCE"), 1)
        self.assertNotIn("DUPLICATE_TRANSCRIPT_SHOULD_NOT_APPEAR", prompt)

    def test_coach_prompt_uses_language_of_focused_interview_answer(self):
        delta = SimpleNamespace(
            status_code=200,
            output=SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="Try this structure."))]),
        )
        payload = {
            "question": "How can I improve this?", "reference": "Question 1", "history": [],
            "transcript": "",
            "analysis": {"reference_detail": {
                "question": "Tell me about your approach.",
                "answer": "I first reviewed the user feedback and then proposed a solution.",
            }},
        }
        with self.assertLogs(main.logger, level="INFO") as captured:
            (_, _body), call = self.run_coach(payload, delta)
        prompt = call.call_args.kwargs["messages"][0]["content"]
        self.assertIn("本次面试的主要语言是 English", prompt)
        self.assertIn("建议和示例也必须遵循此语言", prompt)
        self.assertNotIn("RAW_QA_SHOULD_NOT_APPEAR", prompt)
        self.assertIn("Coach first_content status=success duration_ms=", "\n".join(captured.output))

    def test_question_specific_prompt_does_not_need_full_transcript(self):
        delta = SimpleNamespace(status_code=200, output=SimpleNamespace(choices=[]))
        payload = {
            "question": "如何改进？", "reference": "Question 2", "history": [], "transcript": "",
            "analysis": {"reference_detail": {"question": "Q2", "answer": "A2", "analysis": "feedback 2"}},
        }
        (response, _body), call = self.run_coach(payload, delta)
        self.assertEqual(response.status_code, 200)
        prompt = call.call_args.kwargs["messages"][0]["content"]
        self.assertIn("Q2", prompt)
        self.assertIn("A2", prompt)
        self.assertNotIn("DUPLICATE_TRANSCRIPT", prompt)


if __name__ == "__main__":
    unittest.main()
