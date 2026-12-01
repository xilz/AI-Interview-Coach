"""V1.2 contracts. Optional additions preserve legacy stored records."""
import hashlib
import re
import unicodedata
from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator

Text = Annotated[str, Field(min_length=1, pattern=r'\S')]
CapabilityStatus = Literal['clearly_demonstrated', 'partially_demonstrated', 'insufficient_evidence', 'contradictory_evidence']
EvidenceType = Literal['supporting', 'limiting', 'contradictory']


class Contract(BaseModel):
    model_config = ConfigDict(strict=True, extra='forbid')


class Evidence(Contract):
    qa_id: Text
    question: Text
    speaker_verification: Literal['unverified', 'verified']
    quote: Text
    relevance: Text
    evidence_type: EvidenceType


class JDRequirement(Contract):
    requirement_id: Text
    overall_status: CapabilityStatus
    capability_name: Text
    jd_requirement: Text


class ExperienceImprovement(Contract):
    type: Literal['experience_improvement']
    confirmed_quote: Text
    suggestion: Text  # Advice only; never a rewritten or invented experience.


class FuturePractice(Contract):
    type: Literal['future_practice']
    task: Text
    success_criteria: Text


ImprovementPlan = Annotated[ExperienceImprovement | FuturePractice, Field(discriminator='type')]


class DimensionAssessment(Contract):
    dimension_id: Text
    dimension_name: Text
    requirement_id: Text
    status: CapabilityStatus
    evidence: list[Evidence]
    reasoning: Text
    improvement_plans: list[ImprovementPlan]

    @model_validator(mode='after')
    def check_evidence(self):
        kinds = {item.evidence_type for item in self.evidence}
        if self.status in ('clearly_demonstrated', 'partially_demonstrated') and 'supporting' not in kinds:
            raise ValueError('demonstrated status requires supporting evidence')
        if self.status == 'clearly_demonstrated' and 'contradictory' in kinds:
            raise ValueError('clear demonstration conflicts with contradictory evidence')
        if self.status == 'contradictory_evidence' and ('contradictory' not in kinds or 'supporting' in kinds):
            raise ValueError('contradictory status requires explicit contradictory evidence and no supporting evidence')
        if self.status == 'insufficient_evidence' and kinds & {'supporting', 'contradictory'}:
            raise ValueError('insufficient evidence allows limiting only')
        return self


class CapabilityAnalysisV12(Contract):
    schema_version: Literal['1.2']
    jd_requirements: Annotated[list[JDRequirement], Field(min_length=1, max_length=8)]
    dimension_assessments: list[DimensionAssessment]

    @model_validator(mode='after')
    def check_references(self):
        ids = [item.requirement_id for item in self.jd_requirements]
        dimensions = [item.dimension_id for item in self.dimension_assessments]
        references = {item.requirement_id for item in self.dimension_assessments}
        if len(set(ids)) != len(ids) or len(set(dimensions)) != len(dimensions) or set(ids) != references:
            raise ValueError('unique IDs and at least one dimension per requirement required')
        for requirement in self.jd_requirements:
            related = [d for d in self.dimension_assessments if d.requirement_id == requirement.requirement_id]
            if requirement.overall_status != aggregate_status(related):
                raise ValueError('overall_status must match the server aggregation rule')
        return self


def normalize_source(value):
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", value)).strip()


def candidate_source_fragments(pair, transcript):
    if pair.get('answer_source') == 'semantic_v2':
        return []
    if 'turns' not in pair and 'role_status' not in pair:
        # Compatibility for legacy Q&A with a verbatim contiguous answer.
        answer = pair.get('answer', '')
        return [answer] if normalize_source(answer) and normalize_source(answer) in normalize_source(transcript) else []

    turns = pair.get('turns')
    if pair.get('role_status') != 'inferred' or not isinstance(turns, list):
        return []
    fragments = []
    end = 0
    has_interviewer = False
    for turn in turns:
        if not isinstance(turn, dict) or turn.get('role') not in ('candidate', 'interviewer'):
            return []
        quote, start = turn.get('quote'), turn.get('start')
        if not isinstance(quote, str) or not quote.strip() or type(start) is not int:
            return []
        if start < end or transcript[start:start + len(quote)] != quote:
            return []
        end = start + len(quote)
        if turn['role'] == 'candidate':
            fragments.append(quote)
        else:
            has_interviewer = True
    return fragments if has_interviewer else []


def prepare_qa_sources(qa_pairs, transcript):
    """Server-owned stable IDs within a transcript; model identity claims are ignored."""
    scope = hashlib.sha256(transcript.encode()).hexdigest()[:16]
    return [dict(pair, qa_id=f"qa-{scope}-{index}", speaker_verification='unverified',
                 source_fragments=candidate_source_fragments(pair, transcript))
            for index, pair in enumerate(qa_pairs)]


def evidence_matches(pair, quote):
    fragments = pair.get('source_fragments')
    if fragments is None:
        fragments = [pair.get('answer', '')] if 'turns' not in pair and 'role_status' not in pair else []
    return bool(quote) and any(quote in normalize_source(fragment) for fragment in fragments)


def aggregate_status(dimensions):
    """Server is authoritative: all clear => clear; mixed support => partial;
    explicit counter evidence without support => contradictory; otherwise insufficient.
    """
    kinds = {e.evidence_type for d in dimensions for e in d.evidence}
    if 'supporting' in kinds:
        if all(d.status == 'clearly_demonstrated' for d in dimensions) and 'contradictory' not in kinds:
            return 'clearly_demonstrated'
        return 'partially_demonstrated'
    return 'contradictory_evidence' if 'contradictory' in kinds else 'insufficient_evidence'


class SourceValidationError(ValueError):
    category = 'qa_source_error'

    def __init__(self, code, path, source_index=None, stage='model_source_validation'):
        super().__init__(code)
        self.code, self.path = code, path
        self.source_index, self.stage = source_index, stage
        self.retryable = code != 'duplicate_source_qa_id'


def validate_capability_v12(value, qa_pairs, confirmed_experiences=(), *, transcript=None,
                            trusted_speaker_sources=None):
    """Trusted mappings are server-owned qa_id -> candidate, never model payloads."""
    result = CapabilityAnalysisV12.model_validate(value)
    pairs, indices = {}, {}
    for index, pair in enumerate(qa_pairs):
        if pair['qa_id'] in pairs:
            raise SourceValidationError('duplicate_source_qa_id', f'qa_pairs[{index}].qa_id', index)
        pairs[pair['qa_id']], indices[pair['qa_id']] = pair, index
    for di, dimension in enumerate(result.dimension_assessments):
        for ei, evidence in enumerate(dimension.evidence):
            path = f'dimension_assessments[{di}].evidence[{ei}]'
            pair = pairs.get(evidence.qa_id)
            if pair is None:
                raise SourceValidationError('invalid_qa_id', path + '.qa_id')
            index = indices[evidence.qa_id]
            if normalize_source(evidence.question) != normalize_source(pair['question']):
                raise SourceValidationError('question_mismatch', path + '.question', index)
            if not evidence_matches(pair, normalize_source(evidence.quote)):
                raise SourceValidationError('quote_mismatch', path + '.quote', index)
            if transcript is not None:
                fragments = candidate_source_fragments(pair, transcript)
                if not evidence_matches({'source_fragments': fragments}, normalize_source(evidence.quote)):
                    raise SourceValidationError('answer_not_in_transcript', f'qa_pairs[{index}].answer', index)
            verified = (trusted_speaker_sources or {}).get(evidence.qa_id) == 'candidate'
            if evidence.speaker_verification == 'verified' and not verified:
                raise ValueError('speaker verification requires trusted upstream mapping')
            evidence.speaker_verification = 'verified' if verified else 'unverified'
        for plan in dimension.improvement_plans:
            if isinstance(plan, ExperienceImprovement) and plan.confirmed_quote not in confirmed_experiences:
                raise ValueError('experience improvement requires a user-confirmed source')
    return result.model_dump()


def legacy_future_suggestion(dimensions, requirement_id):
    """Present only validated future tasks; never rewrite past experience."""
    suggestions = []
    for dimension in dimensions:
        if dimension['requirement_id'] != requirement_id:
            continue
        for plan in dimension['improvement_plans']:
            if plan['type'] == 'future_practice':
                text = f"未来实践建议（非既有成果）：{plan['task']}；验收标准：{plan['success_criteria']}"
                if text not in suggestions:
                    suggestions.append(text)
    return '\n'.join(suggestions) or None


def legacy_projection(value):
    """Compatibility view derived exclusively from validated V1.2 judgments."""
    return [dict(capability_name=r['capability_name'], jd_requirement=r['jd_requirement'],
                 status=r['overall_status'], evidence=[{k: e[k] for k in ('question', 'quote', 'relevance')}
                 for d in value['dimension_assessments'] if d['requirement_id'] == r['requirement_id'] for e in d['evidence']],
                 reasoning=' '.join(d['reasoning'] for d in value['dimension_assessments'] if d['requirement_id'] == r['requirement_id']),
                 improvement_suggestion=legacy_future_suggestion(value['dimension_assessments'], r['requirement_id'])) for r in value['jd_requirements']]


class ModelEvidence(Contract):
    qa_id: Text
    question: Text
    quote: Text
    relevance: Text
    evidence_type: EvidenceType


class ModelDimension(Contract):
    dimension_id: Text
    dimension_name: Text
    requirement_id: Text
    status: CapabilityStatus
    evidence: list[ModelEvidence]
    reasoning: Text
    improvement_plans: list[FuturePractice]


class ModelCapabilityOutput(Contract):
    schema_version: Literal['1.2']
    # Empty arrays signal no explicit requirements; never persisted as V1.2 success.
    jd_requirements: Annotated[list[JDRequirement], Field(max_length=8)]
    dimension_assessments: list[ModelDimension]
