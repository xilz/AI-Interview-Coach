import type { Interview, InterviewJourney } from './storage/types.ts'

export const JOURNEY_CONTEXT_BYTES = 24_000
const encoder = new TextEncoder()

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function string(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

function records(value: unknown) {
  return Array.isArray(value) ? value.map(object) : []
}

export function journeyCoachInterviews(journeyId: string, interviews: Interview[]) {
  return interviews.filter(item => item.journeyId === journeyId && item.status === 'analyzed' && item.analysis)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .flatMap(item => {
      const analysis = item.analysis!
      const feedback = records(analysis.qa_analysis)
      const qa = records(analysis.qa_pairs).flatMap((pair, index) => {
        if (pair.role_status !== 'inferred' || !string(pair.question) || !string(pair.answer)) return []
        const semantic = pair.answer_source === 'semantic_v2' && analysis.answer_source === 'semantic_v2'
        let question = string(pair.question)
        let answer = string(pair.answer)
        if (!semantic) {
          const turns = records(pair.turns)
          if (!turns.some(turn => turn.role === 'interviewer') ||
              turns.some(turn => turn.role !== 'candidate' && turn.role !== 'interviewer')) return []
          if (turns.some(turn => !string(turn.quote) || !item.transcript.includes(string(turn.quote)))) return []
          const quotesFrom = (role: string) => turns.filter(turn => turn.role === role).map(turn => string(turn.quote)).join('\n')
          question = quotesFrom('interviewer')
          answer = quotesFrom('candidate')
          if (!answer) return []
        }
        const detail = feedback[index]
        return [{
          question, answer,
          ...(semantic ? { answer_source: 'semantic_v2' as const } : {}),
          feedback: detail?.role_status === 'inferred' && detail.question === pair.question && detail.answer === pair.answer
            ? [string(detail.summary), ...records(detail.improvements).map(item => string(item.next_step))]
              .filter(Boolean).join('\n') : '',
        }]
      })
      if (!qa.length) return []
      return [{
        id: item.id, round: string(item.round), date: item.createdAt, role: string(item.role), jd: string(item.jd),
        review: [string(analysis.overall_summary), ...records(analysis.overall_summary_points)
          .map(point => [string(point.title), string(point.detail)].filter(Boolean).join(' — '))].filter(Boolean).join('\n'),
        qa,
      }]
    })
}

type Source = ReturnType<typeof journeyCoachInterviews>[number]

export async function journeyContextVersion(journey: InterviewJourney, interviews: Source[]) {
  // Include the entire eligible corpus, even evidence omitted by this turn's budget.
  const input = JSON.stringify([journey.id, journey.role, journey.company, journey.defaultJd, interviews])
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(input))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

function terms(value: string) {
  return value.toLowerCase().match(/[\p{Script=Han}]|[\p{L}\p{N}]+/gu) ?? []
}

function clip(value: string, length: number) {
  return value.slice(0, length).replace(/[\uD800-\uDBFF]$/, '')
}

export function buildJourneyCoachContext(journey: InterviewJourney, sources: Source[], question: string) {
  const metadata = {
    id: journey.id, name: clip(journey.name, 160), role: clip(journey.role, 160),
    company: clip(journey.company, 160), defaultJd: clip(journey.defaultJd, 1000),
  }
  const context = {
    journey: metadata, eligibleCount: sources.length, omitted: journey.name !== metadata.name ||
      journey.role !== metadata.role || journey.company !== metadata.company || journey.defaultJd !== metadata.defaultJd,
    interviews: [] as Source[],
  }
  const fits = () => encoder.encode(JSON.stringify(context)).byteLength <= JOURNEY_CONTEXT_BYTES
  // Reserve space for one actual Q&A per admitted interview before adding more evidence.
  const query = new Set(terms(question))
  const score = (qa: Source['qa'][number]) => new Set(terms(qa.question + ' ' + qa.answer).filter(term => query.has(term))).size
  const compactQA = (qa: Source['qa'][number]) => ({
    ...qa,
    question: clip(qa.question, 240), answer: clip(qa.answer, 1000), feedback: clip(qa.feedback, 300),
  })
  const admitted: { target: Source; remaining: Source['qa'] }[] = []
  for (const source of [...sources].reverse()) {
    const ranked = source.qa.map(qa => ({ qa, score: score(qa) })).sort((a, b) => b.score - a.score).map(item => item.qa)
    const [top, ...remaining] = ranked
    const first = compactQA(top)
    const target = { ...source, round: clip(source.round, 100), role: clip(source.role, 160),
      jd: clip(source.jd, 500), review: clip(source.review, 500), qa: [first] }
    context.interviews.push(target)
    if (!fits()) {
      context.interviews.pop()
      context.omitted = true
      continue
    }
    admitted.push({ target, remaining })
    if (target.jd !== source.jd || target.review !== source.review || target.role !== source.role ||
        target.round !== source.round || first.question !== top.question || first.answer !== top.answer ||
        first.feedback !== top.feedback) context.omitted = true
  }
  const extras = admitted.flatMap(({ target, remaining }) => remaining.map(qa => ({ target, qa, score: score(qa) })))
    .sort((a, b) => b.score - a.score)
  for (const { target, qa } of extras) {
    const next = compactQA(qa)
    target.qa.push(next)
    if (!fits()) {
      target.qa.pop()
      context.omitted = true
      break
    }
    if (next.question !== qa.question || next.answer !== qa.answer || next.feedback !== qa.feedback) context.omitted = true
  }
  return context
}
