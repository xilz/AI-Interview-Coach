import type { Interview, InterviewJourney } from './storage/types'

const numberedRounds = Array.from({ length: 5 }, (_, index) => `Round ${index + 1}`)
export const interviewRounds = [...numberedRounds, 'Final Round', 'HR Interview', 'Technical Interview', 'Case Interview', 'Other']

export function journeyUploadDefaults(journey: InterviewJourney, interviews: Interview[]) {
  const rounds = interviews.filter(interview => interview.journeyId === journey.id).map(interview => interview.round)
  const highest = Math.max(-1, ...rounds.map(round => numberedRounds.indexOf(round)))
  const round = rounds.includes('Final Round') ? 'Other' : numberedRounds[highest + 1] ?? 'Final Round'
  return { role: journey.role, company: journey.company, jd: journey.defaultJd, round }
}

export function journeyLink(id: string) { return `/journey/${encodeURIComponent(id)}` }
export function journeyUploadLink(id: string) { return `/upload?journey=${encodeURIComponent(id)}` }
