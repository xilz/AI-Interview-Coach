export type SummaryPoint = { title: string; detail: string }

export type NextTimeContent = { steps: string[]; examples: string[] }

function isFieldRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}

function normalizedText(value: string) {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase()
}

function uniqueTexts(values: unknown[]) {
  const seen = new Set<string>()
  return values.flatMap((value) => {
    if (typeof value !== 'string' || !value.trim()) return []
    const text = value.trim()
    const key = normalizedText(text)
    if (seen.has(key)) return []
    seen.add(key)
    return [text]
  })
}

export function getNextTimeContent(items: unknown, legacySuggestion: unknown): NextTimeContent {
  const inputItems: unknown[] = Array.isArray(items) ? items : []
  const validItems = inputItems.filter(isFieldRecord)
  const steps = uniqueTexts(validItems.map((item) => item.next_step))
  const examples = uniqueTexts(validItems.map((item) => item.example))

  if (typeof legacySuggestion === 'string' && legacySuggestion.trim()) {
    const legacyKey = normalizedText(legacySuggestion)
    const stepKeys = steps.map(normalizedText)
    const isExistingAlias = stepKeys.includes(legacyKey)
      || (steps.length > 1 && legacyKey === normalizedText(steps.join(' ')))
    if (!isExistingAlias) {
      steps.push(legacySuggestion.trim())
    }
  }

  return { steps, examples }
}

export function removeRepeatedFeedback(feedback: string, nextTimeTexts: string[]) {
  const nextTimeKeys = new Set(nextTimeTexts.map(normalizedText))
  if (nextTimeKeys.has(normalizedText(feedback))) return ''

  return feedback
    .split(/\n\s*\n/)
    .filter((paragraph) => paragraph.trim() && !nextTimeKeys.has(normalizedText(paragraph)))
    .join('\n\n')
    .trim()
}

export function combineIssueAndEvidence(issue: string, evidence: string) {
  const cleanIssue = issue.trim()
  const cleanEvidence = evidence.trim()
  if (!cleanIssue) return cleanEvidence
  if (!cleanEvidence) return cleanIssue
  const normalizedIssue = normalizedText(cleanIssue)
  const normalizedEvidence = normalizedText(cleanEvidence)
  if (normalizedIssue === normalizedEvidence) return cleanIssue
  // Old records sometimes already put a complete evidence sentence in the issue.
  // Only suppress substantial contained text, avoiding accidental matches on short words.
  if (normalizedEvidence.length >= 12 && normalizedIssue.includes(normalizedEvidence)) return cleanIssue
  return `${cleanIssue}：${cleanEvidence}`
}

export function getSummaryPoints(points: unknown, legacySummary: unknown): SummaryPoint[] {
  if (Array.isArray(points)) {
    const normalized = points.flatMap((point: unknown) => {
      if (typeof point === 'string' && point.trim()) return [{ title: '', detail: point.trim() }]
      if (!isFieldRecord(point)) return []
      const detail = typeof point.detail === 'string'
        ? point.detail.trim()
        : typeof point.summary === 'string' ? point.summary.trim() : ''
      if (!detail) return []
      const title = typeof point.title === 'string' ? point.title.trim() : ''
      return [{ title, detail }]
    })
    if (normalized.length) return normalized.slice(0, 4)
  }

  return typeof legacySummary === 'string' && legacySummary.trim()
    ? [{ title: '', detail: legacySummary.trim() }]
    : []
}

export const assessmentLevels = ['Excellent', 'Good', 'Needs Improvement'] as const
type AssessmentLevel = typeof assessmentLevels[number]

export function isAssessmentLevel(value: unknown): value is AssessmentLevel {
  return assessmentLevels.some(level => level === value)
}

export function hasAssessableAnswer(value: unknown): boolean {
  if (!isFieldRecord(value) || value.role_status === 'uncertain') return false
  return (typeof value.answer === 'string' && !!value.answer.trim())
    || (value.role_status === undefined && isAssessmentLevel(value.overall_assessment))
}

export function getOverallAssessment(reported: unknown, questions: unknown[]): AssessmentLevel | 'Not Assessed' {
  const eligible = questions.filter(hasAssessableAnswer)
  if (reported === 'Not Assessed' || eligible.length === 0) return 'Not Assessed'
  if (isAssessmentLevel(reported)) return reported
  const ratings = eligible.map(item => isFieldRecord(item) ? item.overall_assessment : undefined)
  if (ratings.includes('Needs Improvement')) return 'Needs Improvement'
  return ratings.every(rating => rating === 'Excellent') ? 'Excellent' : 'Good'
}
