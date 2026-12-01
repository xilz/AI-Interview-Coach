import json
import unittest
from unittest.mock import patch

from compare_qa_extraction import aggregate, main, replay
from qa_dataset import SAMPLES
from qa_diagnostics import diagnostics
from qa_metrics import semantic_scores
from qa_unit_candidate import reconstruct_candidate
from semantic_sprint import ROOT, score
from qa_units import UnitExtractionError, segment_transcript


def fixture(transcript, reference):
    units = segment_transcript(transcript)
    groups = []
    assignments = []
    for unit in units:
        start = unit.source_start + len(unit.original_text) - len(unit.original_text.lstrip())
        span = next(span for span in reference if span['start'] <= start < span['end'])
        group, role = span['group'], span['role']
        if group is not None and group > len(groups):
            groups.append({'group_id': group, 'question': 'Synthetic topic', 'role_status': 'inferred', 'subtopics': []})
        assignments.append({'unit_id': unit.unit_id, 'group_id': group, 'role': role if group else None,
                            'skipped': group is None, 'reason': None if group else 'greeting'})
    return {'speakers': {'unlabeled': 'unknown'}, 'groups': groups, 'assignments': assignments}


class EvaluationTests(unittest.TestCase):
    def test_all_synthetic_reference_replays(self):
        self.assertEqual(len(SAMPLES), 8)
        self.assertGreater(len(SAMPLES[-1][1]), 5500)
        with patch.object(main.dashscope.Generation, 'call', side_effect=AssertionError('offline only')):
            for name, transcript, reference in SAMPLES:
                with self.subTest(sample=name):
                    value = fixture(transcript, reference)
                    row = replay(transcript, 'unit', [{'response': json.dumps(value)}], reference)
                    self.assertTrue(row['success'])
                    self.assertEqual(row['semantic'], {'role_accuracy': 1, 'grouping_pairwise_f1': 1, 'reference_qa_coverage': 1})
                    self.assertEqual(row['attempts'], 1)
                    self.assertIsNone(row['captured_provider_metrics'][0]['input_tokens'])

    def test_candidate_validation_and_synthetic_retry(self):
        _, transcript, reference = SAMPLES[0]
        value = fixture(transcript, reference)
        units = segment_transcript(transcript)
        valid = value['assignments']
        for entries, error in [(valid + valid[-1:], 'duplicate_unit'), (valid[::-1], 'out_of_order'),
                               (valid[:-1], 'unaccounted_units'),
                               ([dict(valid[0], unit_id=0), *valid[1:]], 'invalid_unit_range'),
                               ([dict(valid[0], group_id=1), *valid[1:]], 'conflicting_skip_assignment')]:
            with self.subTest(error=error), self.assertRaisesRegex(UnitExtractionError, error):
                reconstruct_candidate(dict(value, assignments=entries), units, transcript)
        row = replay(transcript, 'unit', [{'response': '{'}, {'response': json.dumps(value)}], reference)
        self.assertEqual(aggregate([row]), {'extraction_success_rate': 1, 'structured_output_validation_failure_rate': .5, 'retry_rate': 1})

    def test_range_diagnostics_hide_text_and_preserve_both_roles(self):
        transcript = '秘密测试。回答。'
        response = {'qa_pairs': [{'turns': [
            {'start_unit': 1, 'end_unit': 2, 'role': 'interviewer'},
            {'start_unit': 2, 'end_unit': 2, 'role': 'candidate'},
        ]}]}
        hidden = diagnostics(transcript, response)
        self.assertEqual(hidden['multiply_claimed_units'], [2])
        self.assertEqual(len(hidden['units'][1]['assignments']), 2)
        self.assertNotIn('秘密测试', json.dumps(hidden, ensure_ascii=False))
        self.assertEqual(diagnostics(transcript, response, show_text=True)['units'][0]['original_text'], '秘密测试。')

    def test_archived_range_bad_cases_and_mocked_repair(self):
        archive = json.loads((ROOT / 'results/qwen-plus-2026-11-29/experiment.json').read_text())
        for name, transcript, reference in SAMPLES:
            if name not in ('mixed_unit', 'repeated'):
                continue
            saved = next(row for row in archive['samples'] if row['protocol'] == 'ids' and row['sample'] == name)
            original = replay(transcript, 'ids', saved['attempts'], reference)
            if name == 'mixed_unit':
                self.assertTrue(original['success'])
                self.assertEqual(score(transcript, reference, original)['mixed_attributed_candidate'], 0)
                self.assertEqual(original['eligible_candidate_spans'], [])
                continue
            self.assertTrue(original['success'])  # Structured extraction, zero eligible groups.
            self.assertEqual(original['eligible_candidate_spans'], [])
            live = json.loads((ROOT / 'results/semantic-sprint-1-live/experiment.json').read_text())
            repeated = next(row for row in live['samples'] if row['sample'] == name)
            first, retry = repeated['attempts']
            self.assertEqual(replay(transcript, 'ids', [first], reference)['eligible_candidate_spans'], [])
            repaired = replay(transcript, 'ids', [retry], reference)
            self.assertTrue(repaired['success'])
            candidate_spans = repaired['eligible_candidate_spans']
            self.assertEqual(len(candidate_spans), 1)
            span = candidate_spans[0]
            self.assertEqual(transcript[span['start']:span['end']], '嗯。' * 25 + '没有。')
            self.assertEqual(score(transcript, reference, repaired)['eligible_candidate_coverage'], .5)

    def test_coverage_does_not_equal_semantic_correctness(self):
        _, transcript, reference = SAMPLES[3]
        wrong = [[dict(span, role='candidate') for span in reference[:2]],
                 [dict(span, role='candidate') for span in reference[2:]]]
        scores = semantic_scores(transcript, wrong, reference)
        self.assertEqual(scores['reference_qa_coverage'], 1)
        self.assertLess(scores['role_accuracy'], 1)
        self.assertLess(scores['grouping_pairwise_f1'], 1)
