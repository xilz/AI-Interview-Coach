import copy
import json
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient

import main
from capability_schema import candidate_source_fragments
from qa_units import reconstruct_units, segment_transcript


def turn(role, start, end=None):
    return {'role': role, 'start_unit': start, 'end_unit': start if end is None else end}


def payload(turns, skips=()):
    return {'speakers': {'unlabeled': 'unknown'}, 'qa_pairs': [
        {'question': '模型标题', 'role_status': 'inferred', 'subtopics': [], 'turns': turns},
    ], 'skipped': list(skips)}


class UnitExtractionTests(TestCase):
    def test_segmentation_preserves_long_unpunctuated_unicode_and_repeated_text(self):
        transcript = '\r\n  对。对。\r\n' + '嗯我没有用过 Vite 😀不知道 ' * 400 + '末尾'
        units = segment_transcript(transcript)
        self.assertGreater(len(transcript), 5500)
        self.assertEqual(units, segment_transcript(transcript))
        self.assertEqual([unit.original_text for unit in units[:2]], ['  对。', '对。'])
        covered = [False] * len(transcript)
        for unit in units:
            self.assertLessEqual(len(unit.original_text), 240)
            self.assertEqual(transcript[unit.source_start:unit.source_end], unit.original_text)
            covered[unit.source_start:unit.source_end] = [True] * len(unit.original_text)
        self.assertTrue(all(flag or char.isspace() for flag, char in zip(covered, transcript)))

    def test_followups_roles_repeat_skip_and_source_spans(self):
        transcript = '你好。\n用过吗？\n没有。\n确定吗？\n没有。\n我不确定后续情况😀。'
        units = segment_transcript(transcript)
        value = payload([turn('interviewer', 2), turn('candidate', 3), turn('interviewer', 4),
                         turn('candidate', 5, 6)], [{'reason': 'greeting', 'start_unit': 1, 'end_unit': 1}])
        pair, = reconstruct_units(value, units, transcript)['qa_pairs']
        self.assertEqual(pair['answer'], '没有。\n没有。\n我不确定后续情况😀。')
        self.assertEqual(candidate_source_fragments(pair, transcript), ['没有。', '没有。\n我不确定后续情况😀。'])
        self.assertNotEqual(pair['turns'][1]['start'], pair['turns'][3]['start'])
        self.assertNotIn(pair['question'], pair['answer'])

    def test_mixed_unit_unknown_and_conflicting_explicit_roles(self):
        transcript = '提问与回答没有清楚的边界'
        pair, = reconstruct_units(payload([turn('unknown', 1)]), segment_transcript(transcript), transcript)['qa_pairs']
        self.assertEqual((pair['role_status'], pair['answer']), ('uncertain', ''))
        self.assertEqual(pair['turns'][0]['quote'], transcript)
        labeled = 'Interviewer: Is it done Candidate: no'
        result = reconstruct_units(payload([turn('candidate', 1, 2)]), segment_transcript(labeled), labeled)
        self.assertEqual(result['qa_pairs'][0]['role_status'], 'uncertain')

    def test_invalid_duplicate_reversed_missing_and_cross_group_conflict(self):
        transcript = '问？答。'
        units = segment_transcript(transcript)
        for turns, error in [
            ([turn('candidate', 0, 2)], 'invalid_unit_range'),
            ([turn('candidate', 2, 1)], 'invalid_unit_range'),
            ([turn('interviewer', 1, 2), turn('candidate', 2)], 'duplicate_or_overlap'),
            ([turn('candidate', 2), turn('interviewer', 1)], 'out_of_order'),
            ([turn('interviewer', 1)], 'unaccounted_units'),
            ([turn('speaker', 1, 2)], 'invalid_role'),
        ]:
            with self.subTest(error=error):
                result = reconstruct_units(payload(turns), units, transcript)
                self.assertTrue(result['analysis_scope_limited'])
                self.assertEqual(result['qa_pairs'][0]['answer'], '')
        value = payload([turn('interviewer', 1), turn('candidate', 2)])
        value['qa_pairs'].append(copy.deepcopy(value['qa_pairs'][0]))
        result = reconstruct_units(value, units, transcript)
        self.assertEqual([pair['answer'] for pair in result['qa_pairs']], ['', ''])

    def test_saved_transcript_analysis_and_bounded_truncation_repair(self):
        transcript = 'Have you shipped it?\nNo, I have not.'
        value = payload([turn('interviewer', 1), turn('candidate', 2)])
        evaluated = {'qa_analysis': [{'question': 'topic', 'answer': 'untrusted'}]}
        for truncated in (False, True):
            extraction = [json.dumps(value)]
            if truncated:
                extraction.insert(0, '{"speakers":')
            with self.subTest(truncated=truncated), patch.dict(main.os.environ, {'QA_EXTRACTION_PROTOCOL': 'ids'}), patch.object(
                main, 'call_llm', side_effect=[*extraction, json.dumps(evaluated)]
            ) as model, TestClient(main.app) as client:
                response = client.post('/api/interviews/analyze', json={'transcript': transcript})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['transcript'], transcript)
            self.assertEqual(response.json()['qa_analysis'][0]['answer'].strip(), 'No, I have not.')
            self.assertEqual([call.kwargs['stage'] for call in model.call_args_list],
                             ['speaker_qa_extraction'] * len(extraction) + ['overall_question_analysis'])

    def test_adjacent_fragments_recover_one_exact_span_across_hard_split(self):
        answer = '没有使用过' + '混合English😀' * 60
        transcript = '用过吗？\n' + answer
        units = segment_transcript(transcript)
        roles = [turn('interviewer', 1), *(turn('candidate', unit.unit_id) for unit in units[1:])]
        pair, = reconstruct_units(payload(roles), units, transcript)['qa_pairs']
        self.assertEqual(len(pair['turns']), 2)
        self.assertEqual(pair['answer'].lstrip(), answer)
        self.assertEqual(transcript[pair['turns'][1]['start']:], pair['turns'][1]['quote'])

    def test_same_role_repeat_overlap_and_containment_preserve_evidence(self):
        transcript = '问？答一。答二。答三。答四。'
        units = segment_transcript(transcript)
        expected = reconstruct_units(payload([turn('interviewer', 1), turn('candidate', 2, 5)]), units, transcript)
        for ranges in ([(2, 5), (2, 5)], [(2, 4), (3, 5)], [(2, 4), (4, 5)], [(2, 5), (3, 4)]):
            with self.subTest(ranges=ranges):
                actual = reconstruct_units(payload([turn('interviewer', 1), *(turn('candidate', a, b) for a, b in ranges)]),
                                           units, transcript)
                self.assertEqual(actual, expected)
                self.assertEqual(candidate_source_fragments(actual['qa_pairs'][0], transcript), ['答一。答二。答三。答四。'])

    def test_local_role_conflict_does_not_trigger_retry_or_block_independent_group(self):
        transcript = '问一？答一。问二？答二。'
        value = payload([turn('interviewer', 1, 2), turn('candidate', 2)])
        value['qa_pairs'].extend(payload([turn('interviewer', 3), turn('candidate', 4)])['qa_pairs'])
        feedback = {'qa_analysis': [{'question': 'topic', 'answer': 'model output'}]}
        with patch.dict(main.os.environ, {'QA_EXTRACTION_PROTOCOL': 'ids'}), patch.object(
            main, 'call_llm', side_effect=[json.dumps(value), json.dumps(feedback)]
        ) as model:
            result = main.analyze_interview(transcript)
        self.assertEqual(model.call_count, 2)
        self.assertNotIn('答一。', model.call_args.args[0])
        self.assertIn('答二。', model.call_args.args[0])
        self.assertTrue(result['analysis_scope_limited'])
        self.assertEqual([pair['answer'] for pair in result['qa_analysis']], ['', '答二。'])

    def test_benign_omission_and_malformed_skip_do_not_limit_clean_report(self):
        transcript = '你好。问？答。[咳嗽]。'
        value = payload([turn('interviewer', 2), turn('candidate', 3)], [{'bad': 'skip'}])
        result = reconstruct_units(value, segment_transcript(transcript), transcript)
        self.assertNotIn('analysis_scope_limited', result)
        self.assertEqual(result['qa_pairs'][0]['answer'], '答。')

    def test_ambiguous_qualifier_between_groups_withholds_both_groups(self):
        transcript = '问一？做过。仅限本地验证。问二？答二。'
        value = payload([turn('interviewer', 1), turn('candidate', 2)])
        value['qa_pairs'].extend(payload([turn('interviewer', 4), turn('candidate', 5)])['qa_pairs'])
        result = reconstruct_units(value, segment_transcript(transcript), transcript)
        self.assertEqual([pair['answer'] for pair in result['qa_pairs']], ['', ''])
        self.assertTrue(result['analysis_scope_limited'])

    def test_short_meaningful_turns_cannot_be_skipped_but_roles_are_not_assigned(self):
        for text in ('没有。', '不确定。', '没试过。', 'No.', 'Not really.', "I haven't.", "I don’t know.",
                     '面试官：没有。', '没用过。'):
            with self.subTest(text=text):
                units = segment_transcript(text)
                skip = {'start_unit': 1, 'end_unit': 1, 'reason': 'non_speech'}
                result = reconstruct_units({'speakers': {'unlabeled': 'unknown'}, 'qa_pairs': [], 'skipped': [skip]}, units, text)
                self.assertTrue(result['analysis_scope_limited'])
                self.assertEqual(result['qa_pairs'], [])
                pair = reconstruct_units(payload([turn('unknown', 1)]), units, text)['qa_pairs'][0]
                self.assertEqual(pair['turns'], [{'role': 'unknown', 'quote': text, 'start': 0}])
                self.assertEqual(pair['answer'], '')
        text = '[咳嗽]。\n'
        self.assertEqual(reconstruct_units({'speakers': {'unlabeled': 'unknown'}, 'qa_pairs': [],
                         'skipped': [{'start_unit': 1, 'end_unit': 1, 'reason': 'non_speech'}]},
                         segment_transcript(text), text)['qa_pairs'], [])

    def test_mixed_cue_withholds_only_ambiguous_unit_and_excludes_group_from_evaluation(self):
        transcript = '用了什么？首先谁负责 我不确定是同事还是我。No。'
        value = payload([turn('interviewer', 1), turn('candidate', 2, 3)])
        with patch.dict(main.os.environ, {'QA_EXTRACTION_PROTOCOL': 'ids'}), patch.object(
            main, 'call_llm', return_value=json.dumps(value)
        ) as model:
            result = main.analyze_interview(transcript)
        model.assert_called_once()
        pair = result['qa_pairs'][0]
        self.assertEqual([item['role'] for item in pair['turns']], ['interviewer', 'unknown', 'candidate'])
        self.assertEqual(pair['role_status'], 'uncertain')
        self.assertEqual(pair['answer'], '')
        self.assertEqual(result['qa_analysis'][0]['answer'], '')
        self.assertEqual(candidate_source_fragments(pair, transcript), [])
        for item in pair['turns']:
            self.assertEqual(transcript[item['start']:item['start'] + len(item['quote'])], item['quote'])

    def test_explicit_speakers_can_be_separated_and_keep_short_negations(self):
        text = 'Interviewer: 没有第二种方案吗？ Candidate: No. 不确定。'
        units = segment_transcript(text)
        result = reconstruct_units(payload([turn('interviewer', 1), turn('candidate', 2, 3)]), units, text)
        pair = result['qa_pairs'][0]
        self.assertEqual(pair['role_status'], 'inferred')
        self.assertIn('No. 不确定。', pair['answer'])

    def test_cross_group_claim_withholds_both_without_discarding_third_group(self):
        text = '问一？答一。问二？答二。问三？答三。'
        value = payload([turn('interviewer', 1), turn('candidate', 2, 3)])
        value['qa_pairs'].extend(payload([turn('interviewer', 3), turn('candidate', 4)])['qa_pairs'])
        value['qa_pairs'].extend(payload([turn('interviewer', 5), turn('candidate', 6)])['qa_pairs'])
        result = reconstruct_units(value, segment_transcript(text), text)
        self.assertEqual([pair['answer'] for pair in result['qa_pairs']], ['', '', '答三。'])
        self.assertTrue(result['analysis_scope_limited'])
