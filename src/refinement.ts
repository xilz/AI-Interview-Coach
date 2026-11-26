import type { ReconstructionResult } from './storage/types.ts'
export type RefinementTab = 'structuredAnswer' | 'conciseAnswer' | 'revisionReasons'
export function validRefinement(value: unknown, questionId: string): value is ReconstructionResult {
  if (!value || typeof value !== 'object') return false
  const r = value as ReconstructionResult
  return r.questionId === questionId && typeof r.structuredAnswer === 'string' && !!r.structuredAnswer.trim() && typeof r.conciseAnswer === 'string' && !!r.conciseAnswer.trim() && Array.isArray(r.revisionReasons) && r.revisionReasons.length >= 3 && r.revisionReasons.length <= 5 && r.revisionReasons.every(v => typeof v === 'string' && !!v.trim())
}
export function refinementText(result: ReconstructionResult, tab: RefinementTab): string {
  return tab === 'revisionReasons' ? result.revisionReasons.map((reason, i) => `${i + 1}. ${reason}`).join('\n') : normalizeRefinementMarkdown(result[tab])
}

// Some model responses double-escape JSON newlines. Decode prose only;
// literal escape sequences in fenced and inline code must remain untouched.
export function normalizeRefinementMarkdown(text: string): string {
  return text.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`+[^`]*`+)/g)
    .map((part, index) => index % 2 ? part : part.replace(/\\r\\n|\\n/g, '\n'))
    .join('')
}
