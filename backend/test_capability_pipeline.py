"""Exercise real prompt/parser/validation; mock only general analysis and SDK transport."""
import asyncio
import copy
import json
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import main
from capability_schema import prepare_qa_sources


class CapabilityPipelineTests(unittest.TestCase):
    def setUp(self):
        self.transcript = 'Q I aligned the team. Q I know the theory.'
        self.qa = [{'question': 'Q', 'answer': 'I aligned the team.'}, {'question': 'Q', 'answer': 'I know the theory.'}]
        self.payload = json.loads((Path(__file__).resolve().parents[1] / 'fixtures/capability-v1.2.json').read_text())
        sources = prepare_qa_sources(self.qa, self.transcript)
        for i, requirement in enumerate(self.payload['jd_requirements']):
            requirement['jd_requirement'] = ['Align teams', 'Understand theory', 'Practice delivery'][i]
        for dimension in self.payload['dimension_assessments']:
            dimension['evidence'][0]['qa_id'] = sources[0]['qa_id']
            dimension['evidence'][0].pop('speaker_verification')
            dimension['improvement_plans'] = [p for p in dimension['improvement_plans'] if p['type'] == 'future_practice']
        self.jd = 'Align teams; Understand theory; Practice delivery'

    def run_model(self, payload, jd=None, raw=False):
        response = SimpleNamespace(status_code=200, output=SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=payload if raw else json.dumps(payload)))]))
        with patch.object(main, 'analyze_interview', return_value={'qa_pairs': copy.deepcopy(self.qa), 'qa_analysis': [{'summary': 'general'}]}), patch.object(main.dashscope.Generation, 'call', return_value=response) as call:
            result = asyncio.run(main.analyze_transcript({'transcript': self.transcript, 'jd': self.jd if jd is None else jd, 'role': 'Engineer', 'round': 'Technical'}))
        self.assertEqual(result['qa_analysis'], [{'summary': 'general'}])
        return result, call

    def test_full_object_and_server_speaker(self):
        result, call = self.run_model(self.payload)
        self.assertEqual(result['schema_version'], '1.2')
        self.assertEqual(result['capability_assessment_status'], 'completed')
        self.assertEqual(result['dimension_assessments'][0]['evidence'][0]['speaker_verification'], 'unverified')
        self.assertEqual(result['capability_assessments'][0]['status'], result['jd_requirements'][0]['overall_status'])
        prompt = call.call_args.kwargs['prompt']
        self.assertIn('理论理解与实践经验分开评估', prompt)
        self.assertIn('禁止 experience_improvement', prompt)
        self.assertIn(prepare_qa_sources(self.qa, self.transcript)[0]['qa_id'], prompt)

    def test_legacy_and_no_jd(self):
        result, _ = self.run_model([])
        self.assertEqual(result['capability_assessment_status'], 'completed')
        self.assertNotIn('schema_version', result)
        result, call = self.run_model([], jd=' ')
        call.assert_not_called()
        self.assertNotIn('capability_assessment_status', result)

    def test_invalid_outputs_are_isolated(self):
        variants = ['not JSON', 'null']
        for field, bad in [('qa_id', 'invented'), ('quote', 'fabricated'), ('evidence_type', 'bogus')]:
            value = copy.deepcopy(self.payload)
            value['dimension_assessments'][0]['evidence'][0][field] = bad
            variants.append(json.dumps(value))
        for mutate in ('missing', 'experience', 'short'):
            value = copy.deepcopy(self.payload)
            if mutate == 'missing': del value['dimension_assessments'][0]['reasoning']
            elif mutate == 'overall': value['jd_requirements'][0]['overall_status'] = 'insufficient_evidence'
            elif mutate == 'experience': value['dimension_assessments'][0]['improvement_plans'] = [{'type': 'experience_improvement', 'confirmed_quote': 'I aligned the team.', 'suggestion': 'Invented result'}]
            else: value['jd_requirements'] = value['jd_requirements'][:2]
            variants.append(json.dumps(value))
        for payload in variants:
            with self.subTest(payload=payload):
                result, _ = self.run_model(payload, raw=True)
                self.assertEqual(result['capability_assessment_status'], 'failed')
                self.assertNotIn('schema_version', result)

    def test_role_cannot_ground_requirement(self):
        self.payload['jd_requirements'][0]['jd_requirement'] = 'Engineer must know Kubernetes'
        result, _ = self.run_model(self.payload)
        self.assertEqual(result['capability_assessment_status'], 'failed')

    def test_duplicate_question_uses_exact_id_and_theory_dimension(self):
        dimension = self.payload['dimension_assessments'][1]
        dimension['dimension_name'] = 'Theory understanding'
        evidence = dimension['evidence'][0]
        evidence['qa_id'] = prepare_qa_sources(self.qa, self.transcript)[1]['qa_id']
        evidence['quote'] = 'I know the theory.'
        result, _ = self.run_model(self.payload)
        self.assertEqual(result['capability_assessment_status'], 'completed')
        evidence['qa_id'] = prepare_qa_sources(self.qa, self.transcript)[0]['qa_id']
        result, _ = self.run_model(self.payload)
        self.assertEqual(result['capability_assessment_status'], 'failed')

    def test_short_jds_and_server_overall(self):
        for count in (1, 2):
            value = copy.deepcopy(self.payload)
            value['jd_requirements'] = value['jd_requirements'][:count]
            value['dimension_assessments'] = value['dimension_assessments'][:count]
            value['jd_requirements'][0]['overall_status'] = 'insufficient_evidence'
            result, _ = self.run_model(value)
            self.assertEqual(result['capability_assessment_status'], 'completed')
            self.assertEqual(result['jd_requirements'][0]['overall_status'], 'clearly_demonstrated')

    def test_empty_requirements_diagnostic(self):
        result, call = self.run_model({'schema_version': '1.2', 'jd_requirements': [], 'dimension_assessments': []})
        self.assertEqual(result['capability_assessment_error'], 'no_explicit_jd_requirements')
        call.assert_called_once()

    def test_source_filter_does_not_change_general_pairs(self):
        self.qa.append({'question': 'Q', 'answer': 'Unlocatable answer'})
        result, call = self.run_model(self.payload)
        self.assertEqual(result['qa_pairs'], self.qa)
        self.assertNotIn('Unlocatable answer', call.call_args.kwargs['prompt'])
        self.transcript = 'nothing matches'
        result, call = self.run_model(self.payload)
        call.assert_not_called()
        self.assertEqual(result['capability_assessment_error'], 'qa_source_error')

    def test_retry_diagnostics_are_sanitized(self):
        def response(content):
            return SimpleNamespace(status_code=200, output=SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))]))
        with patch.object(main.dashscope.Generation, 'call', side_effect=[response('bad json'), response(json.dumps(self.payload))]) as call, self.assertLogs(main.logger, level='INFO') as captured:
            sources = prepare_qa_sources(self.qa, self.transcript)
            result = main.analyze_capabilities(self.jd, 'Engineer', 'Technical', sources)
        self.assertEqual(call.call_count, 2)
        self.assertEqual(result['schema_version'], '1.2')
        logs = ' '.join(captured.output)
        self.assertIn('category=json_error', logs)
        self.assertIn('first_success=False', logs)
        self.assertIn('final=completed', logs)
        self.assertNotIn(self.jd, logs)
        self.assertNotIn(self.qa[0]['answer'], logs)

    def test_case_a_evidence_first_prompt_and_legacy_future_advice(self):
        quote = '我先整理了用户反馈，发现主要是问题是呃订单状态不够清晰。'
        self.qa = [{'question': '如何识别痛点？', 'answer': quote}]
        self.transcript = '如何识别痛点？' + quote
        self.jd = '识别用户痛点'
        value = copy.deepcopy(self.payload)
        value['jd_requirements'] = [dict(value['jd_requirements'][0], jd_requirement=self.jd)]
        dimension = value['dimension_assessments'][0]
        dimension['status'] = 'partially_demonstrated'
        dimension['reasoning'] = '已整理反馈并识别问题，但未说明样本量和验证方法。'
        dimension['evidence'] = [dict(qa_id=prepare_qa_sources(self.qa, self.transcript)[0]['qa_id'], question=self.qa[0]['question'], quote=quote, relevance='已开展痛点识别实践', evidence_type='supporting')]
        value['dimension_assessments'] = [dimension]
        result, call = self.run_model(value)
        self.assertEqual(result['jd_requirements'][0]['overall_status'], 'partially_demonstrated')
        self.assertEqual(result['dimension_assessments'][0]['evidence'][0]['quote'], quote)
        self.assertIn('未来实践建议（非既有成果）', result['capability_assessments'][0]['improvement_suggestion'])
        prompt = call.call_args.kwargs['prompt']
        for instruction in ('证据优先', '完整 STAR', '不机械要求', '不得无依据推断其职责', '确定确定', '待设定目标', '先测基线再设目标'):
            self.assertIn(instruction, prompt)

    def test_original_candidate_fragments_survive_display_cleanup_and_grouping(self):
        from qa_grouping import prepare_groups

        turns = []
        self.transcript = ''
        for role, quote in [
            ('interviewer', 'Q'),
            ('candidate', '嗯， I aligned the team.'),
            ('interviewer', 'Did you measure it?'),
            ('candidate', 'I did not measure it. I am unsure.'),
        ]:
            turns.append({'role': role, 'quote': quote, 'start': len(self.transcript)})
            self.transcript += quote + '\n'
        extracted = {'qa_pairs': [{'question': 'Q', 'answer': '', 'role_status': 'inferred', 'turns': turns}]}
        self.qa = prepare_groups(extracted, self.transcript)['qa_pairs']
        self.assertNotIn('嗯', self.qa[0]['answer'])
        self.assertNotIn(self.qa[0]['answer'], self.transcript)
        source_id = prepare_qa_sources(self.qa, self.transcript)[0]['qa_id']
        for dimension in self.payload['dimension_assessments']:
            dimension['evidence'][0]['qa_id'] = source_id
        evidence = self.payload['dimension_assessments'][0]['evidence']
        evidence[0]['quote'] = turns[1]['quote']
        evidence.append(dict(evidence[0], quote=turns[3]['quote'], evidence_type='limiting'))

        result, call = self.run_model(self.payload)
        self.assertEqual(result['capability_assessment_status'], 'completed')
        self.assertEqual(result['transcript'], self.transcript)
        self.assertEqual(result['qa_pairs'][0]['turns'], turns)
        self.assertEqual([item['quote'] for item in result['dimension_assessments'][0]['evidence']],
                         [turns[1]['quote'], turns[3]['quote']])
        self.assertIn(turns[3]['quote'], call.call_args.kwargs['prompt'])

        for bad in ['I measured it.', 'Did you measure it?', self.qa[0]['answer']]:
            with self.subTest(quote=bad):
                evidence[0]['quote'] = bad
                result, _ = self.run_model(self.payload)
                self.assertEqual(result['capability_assessment_status'], 'failed')

        self.qa[0]['role_status'] = 'uncertain'
        result, call = self.run_model(self.payload)
        self.assertEqual(result['capability_assessment_status'], 'failed')
        call.assert_not_called()

    def test_single_turn_requires_original_offset_and_candidate_role(self):
        question, answer = 'Q', 'I aligned the team.'
        self.transcript = f'{question}\n{answer}'
        turns = [
            {'role': 'interviewer', 'quote': question, 'start': 0},
            {'role': 'candidate', 'quote': answer, 'start': 2},
        ]
        self.qa = [{'question': question, 'answer': answer, 'role_status': 'inferred', 'turns': turns}]
        source_id = prepare_qa_sources(self.qa, self.transcript)[0]['qa_id']
        for dimension in self.payload['dimension_assessments']:
            dimension['evidence'][0]['qa_id'] = source_id

        result, call = self.run_model(self.payload)
        self.assertEqual(result['capability_assessment_status'], 'completed')
        call.assert_called_once()
        turns[1]['start'] = 3
        result, call = self.run_model(self.payload)
        self.assertEqual(result['capability_assessment_status'], 'failed')
        call.assert_not_called()
