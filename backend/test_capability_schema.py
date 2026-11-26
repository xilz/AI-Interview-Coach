import copy
import json
import unittest
from pathlib import Path
from capability_schema import CapabilityAnalysisV12, validate_capability_v12

FIXTURE = Path(__file__).resolve().parents[1] / 'fixtures/capability-v1.2.json'


class SchemaTests(unittest.TestCase):
    def setUp(self):
        self.value = json.loads(FIXTURE.read_text())
        self.qa = [{'qa_id': 'qa-0', 'question': 'Q', 'answer': 'I aligned the team.'}]

    def test_typescript_fixture_matches_shared_json(self):
        source = (FIXTURE.parents[0].parent / 'src/storage/capabilitySchema.contract.ts').read_text()
        literal = source.split('export const checkedCapabilityFixture = ', 1)[1].split(' satisfies CapabilityAnalysisV12', 1)[0]
        self.assertEqual(json.loads(literal), self.value)

    def test_requirement_bounds_and_reference_integrity(self):
        for count in (0, 9):
            value = copy.deepcopy(self.value)
            value['jd_requirements'] = [dict(value['jd_requirements'][0], requirement_id=str(i)) for i in range(count)]
            with self.assertRaises(ValueError):
                CapabilityAnalysisV12.model_validate(value)
        self.value['dimension_assessments'][0]['requirement_id'] = 'missing'
        with self.assertRaises(ValueError):
            CapabilityAnalysisV12.model_validate(self.value)

    def test_shared_fixture(self):
        self.assertEqual(validate_capability_v12(self.value, self.qa, ['I aligned the team.']), self.value)

    def test_every_required_field_and_illegal_type(self):
        def visit(node, path=()):
            if isinstance(node, dict):
                for key, value in node.items():
                    for replacement in (None, 42, {}, []):
                        if replacement == value or (replacement == [] and (key == 'improvement_plans' or (key == 'evidence' and node.get('status') == 'insufficient_evidence'))):
                            continue
                        mutated = copy.deepcopy(self.value)
                        target = mutated
                        for part in path:
                            target = target[part]
                        target[key] = replacement
                        with self.subTest(path=path, key=key, replacement=replacement):
                            with self.assertRaises(ValueError):
                                CapabilityAnalysisV12.model_validate(mutated)
                    mutated = copy.deepcopy(self.value)
                    target = mutated
                    for part in path:
                        target = target[part]
                    del target[key]
                    with self.assertRaises(ValueError):
                        CapabilityAnalysisV12.model_validate(mutated)
                    yield from visit(value, (*path, key))
            elif isinstance(node, list):
                for i, value in enumerate(node):
                    yield from visit(value, (*path, i))
            return
        list(visit(self.value))

    def test_enums_and_empty_strings(self):
        for node, field in [(self.value, 'schema_version'), (self.value['dimension_assessments'][0], 'status'),
                            (self.value['dimension_assessments'][0]['evidence'][0], 'evidence_type'),
                            (self.value['dimension_assessments'][0]['improvement_plans'][0], 'type')]:
            original = node[field]
            for invalid in ('bogus', '', ' '):
                node[field] = invalid
                with self.assertRaises(ValueError):
                    CapabilityAnalysisV12.model_validate(self.value)
            node[field] = original

    def test_confirmation_and_quote_required(self):
        with self.assertRaises(ValueError):
            validate_capability_v12(self.value, self.qa)
        with self.assertRaises(ValueError):
            validate_capability_v12(self.value, [], ['I aligned the team.'])

    def test_contradiction_is_never_inferred_from_absence(self):
        dimension = self.value['dimension_assessments'][0]
        dimension['status'] = 'contradictory_evidence'
        dimension['evidence'] = []
        with self.assertRaises(ValueError):
            CapabilityAnalysisV12.model_validate(self.value)
        dimension['evidence'] = [{'qa_id': 'qa-0', 'speaker_verification': 'unverified', 'question': 'Q', 'quote': 'I aligned the team.', 'relevance': 'Explicit counter evidence', 'evidence_type': 'contradictory'}]
        self.value['jd_requirements'][0]['overall_status'] = 'contradictory_evidence'
        CapabilityAnalysisV12.model_validate(self.value)

    def test_all_statuses_and_evidence_types(self):
        dimension = self.value['dimension_assessments'][0]
        for status, kinds in [('clearly_demonstrated', ['supporting']), ('partially_demonstrated', ['supporting', 'limiting']), ('insufficient_evidence', []), ('contradictory_evidence', ['contradictory'])]:
            self.value['jd_requirements'][0]['overall_status'] = status
            dimension['status'] = status
            dimension['evidence'] = [dict(qa_id='qa-0', speaker_verification='unverified', question='Q', quote='I aligned the team.', relevance='Evidence', evidence_type=kind) for kind in kinds]
            CapabilityAnalysisV12.model_validate(self.value)

    def test_multiple_dimensions_and_duplicate_ids(self):
        extra = copy.deepcopy(self.value['dimension_assessments'][0])
        extra['dimension_id'] = 'extra'
        self.value['dimension_assessments'].append(extra)
        CapabilityAnalysisV12.model_validate(self.value)
        extra['dimension_id'] = self.value['dimension_assessments'][0]['dimension_id']
        with self.assertRaises(ValueError):
            CapabilityAnalysisV12.model_validate(self.value)

    def test_clear_requires_support_and_rejects_counter_evidence(self):
        dimension = self.value['dimension_assessments'][0]
        for kind in ('limiting', 'contradictory'):
            dimension['evidence'][0]['evidence_type'] = kind
            with self.assertRaises(ValueError):
                CapabilityAnalysisV12.model_validate(self.value)
        dimension['evidence'][0]['evidence_type'] = 'supporting'
        dimension['evidence'].append(dict(dimension['evidence'][0], evidence_type='contradictory'))
        with self.assertRaises(ValueError):
            CapabilityAnalysisV12.model_validate(self.value)

    def test_exact_qa_reference_normalization_and_speaker(self):
        qa = [dict(self.qa[0], answer='Different answer'), dict(self.qa[0], qa_id='qa-1')]
        with self.assertRaises(ValueError):
            validate_capability_v12(self.value, qa, ['I aligned the team.'])
        for d in self.value['dimension_assessments']:
            d['evidence'][0]['qa_id'] = 'qa-1'
            d['evidence'][0]['quote'] = 'I  aligned\n the team.'
        result = validate_capability_v12(self.value, qa, ['I aligned the team.'], transcript='Q I aligned the team.')
        self.assertEqual(result['dimension_assessments'][0]['evidence'][0]['speaker_verification'], 'unverified')
        self.value['dimension_assessments'][0]['evidence'][0]['speaker_verification'] = 'verified'
        with self.assertRaises(ValueError):
            validate_capability_v12(self.value, qa, ['I aligned the team.'])
        with self.assertRaises(ValueError):
            validate_capability_v12(self.value, qa, ['I aligned the team.'], transcript='unrelated')

    def test_server_ids_are_stable_and_ignore_model_claims(self):
        from capability_schema import prepare_qa_sources
        pairs = [dict(self.qa[0], qa_id='model-id', speaker_verification='verified')]
        first = prepare_qa_sources(pairs, 'transcript')
        self.assertEqual(first, prepare_qa_sources(pairs, 'transcript'))
        self.assertNotEqual(first[0]['qa_id'], 'model-id')
        self.assertEqual(first[0]['speaker_verification'], 'unverified')

    def test_endpoint_version_boundary_and_isolation(self):
        import asyncio
        from unittest.mock import patch
        import main
        from capability_schema import prepare_qa_sources
        transcript = 'Q I aligned the team.'
        sources = prepare_qa_sources(self.qa, transcript)
        payload = copy.deepcopy(self.value)
        for d in payload['dimension_assessments']:
            d['evidence'][0]['qa_id'] = sources[0]['qa_id']
            d['improvement_plans'] = [p for p in d['improvement_plans'] if p['type'] == 'future_practice']
        for raw, expected, version in [([], 'completed', False), (payload, 'completed', True), ({'schema_version': '1.2'}, 'failed', False)]:
            general = {'qa_pairs': self.qa, 'qa_analysis': [{'summary': 'retained'}]}
            with patch.object(main, 'analyze_interview', return_value=general), patch.object(main, 'analyze_capabilities', return_value=raw):
                response = asyncio.run(main.analyze_transcript({'transcript': transcript, 'jd': 'Align teams'}))
            self.assertEqual(response['capability_assessment_status'], expected)
            self.assertEqual('schema_version' in response, version)
            self.assertEqual(response['qa_analysis'], [{'summary': 'retained'}])
            if version:
                self.assertEqual(response['capability_assessments'][0]['status'], payload['jd_requirements'][0]['overall_status'])

    def test_insufficient_preserves_limiting_and_rejects_support(self):
        dimension = self.value['dimension_assessments'][0]
        dimension['status'] = 'insufficient_evidence'
        self.value['jd_requirements'][0]['overall_status'] = 'insufficient_evidence'
        dimension['evidence'][0]['evidence_type'] = 'limiting'
        result = validate_capability_v12(self.value, self.qa, ['I aligned the team.'])
        self.assertEqual(result['dimension_assessments'][0]['evidence'][0]['evidence_type'], 'limiting')
        for kind in ('supporting', 'contradictory'):
            dimension['evidence'][0]['evidence_type'] = kind
            with self.assertRaises(ValueError):
                CapabilityAnalysisV12.model_validate(self.value)

    def test_partial_requires_support(self):
        dimension = self.value['dimension_assessments'][0]
        dimension['status'] = 'partially_demonstrated'
        dimension['evidence'][0]['evidence_type'] = 'limiting'
        with self.assertRaises(ValueError):
            CapabilityAnalysisV12.model_validate(self.value)

    def test_model_schema_excludes_server_fields_and_experience(self):
        from capability_schema import ModelCapabilityOutput
        schema = json.dumps(ModelCapabilityOutput.model_json_schema())
        self.assertNotIn('speaker_verification', schema)
        self.assertNotIn('experience_improvement', schema)

    def test_legacy_advice_is_scoped_deduplicated_and_future_only(self):
        from capability_schema import legacy_projection
        extra = copy.deepcopy(self.value['dimension_assessments'][0])
        extra['dimension_id'] = 'extra'
        self.value['dimension_assessments'].append(extra)
        result = legacy_projection(self.value)
        self.assertEqual(result[0]['improvement_suggestion'].count('未来实践建议'), 1)
        self.assertNotIn('Clarify your contribution', result[0]['improvement_suggestion'])
        for dimension in self.value['dimension_assessments']:
            if dimension['requirement_id'] == '0':
                dimension['improvement_plans'] = []
        result = legacy_projection(self.value)
        self.assertIsNone(result[0]['improvement_suggestion'])
        self.assertIsNotNone(result[1]['improvement_suggestion'])
