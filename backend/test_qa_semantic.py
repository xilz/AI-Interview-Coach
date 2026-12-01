import json
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient

import main
from capability_schema import candidate_source_fragments
from qa_semantic import normalize_semantic_qa
from reconstruction import ReconstructionRequest, prompt_for


class SemanticMvpTests(TestCase):
    def test_default_only_evaluates_eligible_semantic_answers(self):
        extracted = {"qa_pairs": [
            {"question": "工具经验", "answer": "没有用过。", "status": "assessable"},
            {"question": "其他经验", "answer": "EXCLUDED_CONTEXT", "status": "uncertain"},
            {"question": "其他题", "answer": "", "status": "unanswered"},
        ]}
        feedback = {"qa_analysis": [{"question": "工具经验", "answer": "没有用过。", "summary": "清晰"}]}
        transcript = "你用过吗？嗯，没有用过。"
        with patch.dict(main.os.environ, {}, clear=True), patch.object(
            main, 'call_llm', side_effect=[json.dumps(extracted), json.dumps(feedback)]
        ) as model, TestClient(main.app) as client:
            response = client.post('/api/interviews/analyze', json={'transcript': transcript, 'jd': '工具'})
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result['transcript'], transcript)
        self.assertEqual(result['answer_source'], 'semantic_v2')
        self.assertTrue(result['analysis_scope_limited'])
        self.assertEqual([item['answer'] for item in result['qa_analysis']], ['没有用过。', '', ''])
        self.assertEqual(candidate_source_fragments(result['qa_pairs'][0], transcript), [])
        self.assertEqual([call.kwargs['stage'] for call in model.call_args_list],
                         ['speaker_qa_extraction', 'overall_question_analysis'])
        prompt = model.call_args.args[0]
        self.assertNotIn('EXCLUDED_CONTEXT', prompt)
        self.assertIn('AI 从转录中整理的语义内容', prompt)

    def test_empty_and_blank_results_are_not_assessed(self):
        data = {"qa_pairs": [{"question": "工具经验", "answer": " ", "status": "assessable"}]}
        self.assertTrue(normalize_semantic_qa({'qa_pairs': []})['analysis_scope_limited'])
        with patch.dict(main.os.environ, {'QA_EXTRACTION_PROTOCOL': 'semantic_v2'}), patch.object(
            main, 'call_llm', return_value=json.dumps(data)
        ) as model:
            result = main.analyze_interview('你用过吗？')
        model.assert_called_once()
        self.assertEqual(result['overall_assessment'], 'Not Assessed')
        self.assertEqual(result['qa_analysis'][0]['role_status'], 'uncertain')

    def test_refinement_prompt_labels_semantic_source(self):
        request = ReconstructionRequest(questionId='one', question='用过吗？', answer='没有用过。',
                                        answer_source='semantic_v2')
        self.assertIn('AI 语义整理', prompt_for(request))

    def test_coaches_label_semantic_answers_and_omit_unreliable_context(self):
        available = {"question": "工具", "answer": "没有用过。", "role_status": "inferred",
                     "answer_source": "semantic_v2"}
        unavailable = {"question": "排除", "answer": "EXCLUDED_CONTEXT", "role_status": "uncertain",
                       "answer_source": "semantic_v2"}
        journey = {
            "journey": {"id": "j", "name": "Demo", "role": "Engineer", "company": "", "defaultJd": ""},
            "eligibleCount": 1, "omitted": False,
            "interviews": [{"id": "i", "round": "", "date": "2026-12-01", "role": "Engineer",
                            "jd": "", "review": "", "qa": [{"question": available["question"],
                                "answer": available["answer"], "answer_source": "semantic_v2", "feedback": ""}]}],
        }
        with TestClient(main.app) as client, patch.object(main, '_stream_coach_response', return_value={}) as stream:
            for endpoint, request in [
                ('interviews', {"analysis": {"answer_source": "semantic_v2",
                                             "qa_analysis": [available, unavailable]},
                                "transcript": "UNATTRIBUTED_TRANSCRIPT"}),
                ('interviews', {"analysis": {"reference_detail": available}, "reference": "Question 1"}),
                ('journeys', {"context": journey}),
            ]:
                response = client.post(f'/api/{endpoint}/coach', json=request | {"question": "如何改进？"})
                self.assertEqual(response.status_code, 200)
                prompt = stream.call_args.args[0][0]['content']
                self.assertIn('AI 语义整理', prompt)
                self.assertIn('没有用过。', prompt)
                self.assertNotIn('EXCLUDED_CONTEXT', prompt)
                self.assertNotIn('UNATTRIBUTED_TRANSCRIPT', prompt)
