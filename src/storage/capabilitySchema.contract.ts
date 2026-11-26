// Compile-time shared fixture checked by backend tests.
import type { CapabilityAnalysisV12 } from './types'
export const checkedCapabilityFixture = {
  "schema_version": "1.2",
  "jd_requirements": [
    {
      "requirement_id": "0",
      "capability_name": "Coordination 0",
      "jd_requirement": "Align teams",
      "overall_status": "clearly_demonstrated"
    },
    {
      "requirement_id": "1",
      "capability_name": "Coordination 1",
      "jd_requirement": "Align teams",
      "overall_status": "clearly_demonstrated"
    },
    {
      "requirement_id": "2",
      "capability_name": "Coordination 2",
      "jd_requirement": "Align teams",
      "overall_status": "insufficient_evidence"
    }
  ],
  "dimension_assessments": [
    {
      "requirement_id": "0",
      "status": "clearly_demonstrated",
      "evidence": [
        {
          "question": "Q",
          "quote": "I aligned the team.",
          "relevance": "Coordination",
          "evidence_type": "supporting",
          "qa_id": "qa-0",
          "speaker_verification": "unverified"
        }
      ],
      "reasoning": "Direct evidence",
      "improvement_plans": [
        {
          "type": "experience_improvement",
          "confirmed_quote": "I aligned the team.",
          "suggestion": "Clarify your contribution"
        },
        {
          "type": "future_practice",
          "task": "Practice coordination",
          "success_criteria": "Collect feedback"
        }
      ],
      "dimension_id": "d-0",
      "dimension_name": "Coordination"
    },
    {
      "requirement_id": "1",
      "status": "clearly_demonstrated",
      "evidence": [
        {
          "question": "Q",
          "quote": "I aligned the team.",
          "relevance": "Coordination",
          "evidence_type": "supporting",
          "qa_id": "qa-0",
          "speaker_verification": "unverified"
        }
      ],
      "reasoning": "Direct evidence",
      "improvement_plans": [
        {
          "type": "experience_improvement",
          "confirmed_quote": "I aligned the team.",
          "suggestion": "Clarify your contribution"
        },
        {
          "type": "future_practice",
          "task": "Practice coordination",
          "success_criteria": "Collect feedback"
        }
      ],
      "dimension_id": "d-1",
      "dimension_name": "Coordination"
    },
    {
      "requirement_id": "2",
      "status": "insufficient_evidence",
      "evidence": [
        {
          "question": "Q",
          "quote": "I aligned the team.",
          "relevance": "Coordination",
          "evidence_type": "limiting",
          "qa_id": "qa-0",
          "speaker_verification": "unverified"
        }
      ],
      "reasoning": "Direct evidence",
      "improvement_plans": [
        {
          "type": "experience_improvement",
          "confirmed_quote": "I aligned the team.",
          "suggestion": "Clarify your contribution"
        },
        {
          "type": "future_practice",
          "task": "Practice coordination",
          "success_criteria": "Collect feedback"
        }
      ],
      "dimension_id": "d-2",
      "dimension_name": "Coordination"
    }
  ]
} satisfies CapabilityAnalysisV12
