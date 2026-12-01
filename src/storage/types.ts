export type InterviewStatus = 'transcribed' | 'analyzing' | 'analyzed' | 'analysis_failed' | 'transcription_failed'

export interface InterviewAnalysis {
  schema_version?: '1.2'
  jd_requirements?: JDRequirement[]
  dimension_assessments?: DimensionAssessment[]
  qa_analysis?: unknown[]
  capability_assessments?: CapabilityAssessment[]
  capability_assessment_status?: 'completed' | 'failed'
  answer_source?: 'semantic_v2'
  analysis_scope_limited?: boolean
  overall_assessment?: string
  overall_summary?: string
  overall_summary_points?: unknown[]
  [key: string]: unknown
}

export type CapabilityStatus = 'clearly_demonstrated' | 'partially_demonstrated' | 'insufficient_evidence' | 'contradictory_evidence'
export interface CapabilityEvidence { question: string; quote: string; relevance: string }
export interface CapabilityAssessment { capability_name: string; jd_requirement: string; status: CapabilityStatus; evidence: CapabilityEvidence[]; reasoning: string; improvement_suggestion: string | null }

export interface InterviewFolder {
  id: string
  name: string
  createdAt: string
  updatedAt: string
}

export interface InterviewJourney {
  id: string
  name: string
  role: string
  roleKey: string
  company: string
  defaultJd: string
  revision: number
  createdAt: string
  updatedAt: string
}

export interface Interview {
  reconstructions?: Record<string, unknown>
  folderId?: string
  journeyId?: string
  id: string
  filename?: string
  role: string
  round: string
  company: string
  jd?: string
  transcript: string
  analysis?: InterviewAnalysis
  status: InterviewStatus
  error?: string
  createdAt: string
  updatedAt: string
}

export interface CoachMessage {
  id: string
  interviewId: string
  questionKey?: string
  role: 'user' | 'assistant'
  content: string
  error?: boolean
  incomplete?: boolean
  createdAt: string
}

export interface JourneyCoachMessage extends Omit<CoachMessage, 'interviewId' | 'questionKey'> {
  journeyId: string
  contextVersion: string
}

export type EvidenceType = 'supporting' | 'limiting' | 'contradictory'
// V1.2 contains 1–8 explicit JD requirements; zero is not evaluable.
export interface JDRequirement { requirement_id: string; overall_status: CapabilityStatus; capability_name: string; jd_requirement: string }
export interface Evidence extends CapabilityEvidence { qa_id: string; evidence_type: EvidenceType; speaker_verification: 'unverified' | 'verified' }
export interface QASource { qa_id: string; question: string; answer: string; speaker_verification: 'unverified' | 'verified' }
export type ImprovementPlan =
  | { type: 'experience_improvement'; confirmed_quote: string; suggestion: string }
  | { type: 'future_practice'; task: string; success_criteria: string }
export interface DimensionAssessment {
  dimension_id: string
  dimension_name: string
  requirement_id: string
  status: CapabilityStatus
  evidence: Evidence[]
  reasoning: string
  improvement_plans: ImprovementPlan[]
}
export interface CapabilityAnalysisV12 {
  schema_version: '1.2'
  jd_requirements: JDRequirement[]
  dimension_assessments: DimensionAssessment[]
}

export interface ReconstructionResult {
  questionId: string
  structuredAnswer: string
  conciseAnswer: string
  revisionReasons: string[]
}
