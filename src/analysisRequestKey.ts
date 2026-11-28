export interface AnalysisContext {
  transcript: string
  jd?: string | null
  role?: string | null
  company?: string | null
  round?: string | null
}

export function normalizeAnalysisContext(context: AnalysisContext) {
  return {
    transcript: context.transcript,
    jd: context.jd?.trim() ?? '',
    role: context.role?.trim() ?? '',
    company: context.company?.trim() ?? '',
    round: context.round?.trim() ?? '',
  }
}

export function analysisRequestKey(context: AnalysisContext) {
  return JSON.stringify(normalizeAnalysisContext(context))
}

export function getOrCreateInFlight<T>(requests: Map<string, T>, context: AnalysisContext, create: () => T): T {
  const key = analysisRequestKey(context)
  const existing = requests.get(key)
  if (existing !== undefined) return existing
  const created = create()
  requests.set(key, created)
  return created
}
