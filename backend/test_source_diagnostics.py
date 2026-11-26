import copy
import json
import unittest
from pathlib import Path
from unittest.mock import patch
from capability_schema import SourceValidationError, validate_capability_v12
import main


class SourceDiagnosticsTests(unittest.TestCase):
    def setUp(self):
        self.value = json.loads((Path(__file__).resolve().parents[1] / 'fixtures/capability-v1.2.json').read_text())
        self.qa = [{'qa_id': 'qa-0', 'question': 'Q', 'answer': 'I aligned the team.'}]

    def test_source_codes(self):
        cases = [('qa_id', 'SECRET_MODEL_ID', 'invalid_qa_id'), ('question', 'wrong', 'question_mismatch'), ('quote', 'wrong', 'quote_mismatch')]
        for field, text, code in cases:
            value = copy.deepcopy(self.value)
            value['dimension_assessments'][0]['evidence'][0][field] = text
            with self.assertRaises(SourceValidationError) as caught:
                validate_capability_v12(value, self.qa, ['I aligned the team.'])
            self.assertEqual(caught.exception.code, code)
            self.assertTrue(caught.exception.path.endswith(field))
        with self.assertRaises(SourceValidationError) as caught:
            validate_capability_v12(self.value, self.qa * 2)
        self.assertEqual(caught.exception.code, 'duplicate_source_qa_id')
        self.assertFalse(caught.exception.retryable)
        with self.assertRaises(SourceValidationError) as caught:
            validate_capability_v12(self.value, self.qa, transcript='unrelated')
        self.assertEqual(caught.exception.code, 'answer_not_in_transcript')

    def test_chinese_changes_rejected_but_normalization_allowed(self):
        original = '我呃确定确定，订单状态不够清晰。'
        self.qa[0]['answer'] = original
        for quote in ['我确定确定，订单状态不够清晰。', '我呃确定，订单状态不够清晰。', '我呃确定确定，订单状态不清楚。', '我呃确定确定,订单状态不够清晰。']:
            # ASCII comma is NFKC-equivalent to full-width comma, so use a different punctuation mark.
            if ',' in quote:
                quote = quote.replace(',', '；')
            value = copy.deepcopy(self.value)
            value['dimension_assessments'][0]['evidence'][0]['quote'] = quote
            with self.assertRaises(SourceValidationError):
                validate_capability_v12(value, self.qa)
        self.qa[0]['answer'] = 'Ｉ aligned\n the team.'
        validate_capability_v12(self.value, self.qa, ['I aligned the team.'])

    def test_directed_retry_and_sanitized_diagnostics(self):
        for errors in [ [SourceValidationError('quote_mismatch', 'dimension_assessments[0].evidence[0].quote', 0), {}],
                        [SourceValidationError('invalid_qa_id', 'dimension_assessments[0].evidence[0].qa_id'), SourceValidationError('question_mismatch', 'dimension_assessments[0].evidence[0].question', 0)] ]:
            with patch.object(main, 'call_llm', return_value='{}') as call, self.assertLogs(main.logger, level='INFO') as logs:
                validator = unittest.mock.Mock(side_effect=errors)
                if isinstance(errors[-1], Exception):
                    with self.assertRaises(main.CapabilityOutputError):
                        main._call_capability_json('SAFE_INPUT', validator)
                else:
                    main._call_capability_json('SAFE_INPUT', validator)
            self.assertEqual(call.call_count, 2)
            feedback = call.call_args_list[1].args[0]
            self.assertIn(errors[0].code, feedback)
            self.assertIn(errors[0].path, feedback)
            self.assertNotIn('I aligned', feedback)
            records = [json.loads(line.split('Capability diagnostic ', 1)[1]) for line in logs.output if 'Capability diagnostic ' in line]
            self.assertEqual([r['attempt'] for r in records], [1, 2])
            self.assertEqual(records[0]['request_id'], records[1]['request_id'])
            self.assertNotIn('SECRET_MODEL_ID', ' '.join(logs.output))

    def test_duplicate_sources_never_retry(self):
        with patch.object(main, 'call_llm', return_value='{}') as call:
            with self.assertRaises(main.CapabilityOutputError):
                main._call_capability_json('safe', unittest.mock.Mock(side_effect=SourceValidationError('duplicate_source_qa_id', 'qa_pairs[1].qa_id', 1)))
        call.assert_called_once()

    def test_final_validation_stage_and_general_report(self):
        import asyncio
        general = {'qa_pairs': [{'question': 'Q', 'answer': 'answer'}], 'qa_analysis': [{'summary': 'retained'}]}
        with patch.object(main, 'analyze_interview', return_value=general), patch.object(main, 'analyze_capabilities', return_value={}), patch.object(main, 'validate_capability_v12', side_effect=SourceValidationError('answer_not_in_transcript', 'qa_pairs[0].answer', 0)), self.assertLogs(main.logger, level='INFO') as logs:
            response = asyncio.run(main.analyze_transcript({'transcript': 'Q answer', 'jd': 'safe'}))
        self.assertEqual(response['capability_assessment_error'], 'qa_source_error')
        self.assertEqual(response['qa_analysis'], general['qa_analysis'])
        self.assertIn('"stage": "final_validation"', ' '.join(logs.output))
