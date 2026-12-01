import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { openDB } from 'idb'
import * as db from '../src/storage/db.ts'
import { buildJourneyCoachContext, journeyCoachInterviews, journeyContextVersion, JOURNEY_CONTEXT_BYTES } from '../src/journeyCoachContext.ts'

const date = '2026-11-20T00:00:00.000Z'
const details = { name: 'Hiring flow', company: 'Synthetic Co', role: 'Engineer', defaultJd: 'Current JD' }
const versioned = (journeyId, contextVersion, id = 'chat') =>
  ({ id, journeyId, contextVersion, role: 'assistant', content: 'Journey response', createdAt: date })

function interview(id, journeyId, overrides = {}) {
  const answer = 'I configured synthetic routing.'
  const question = 'How did you configure routing?'
  const pair = { question, answer, role_status: 'inferred',
    turns: [{ role: 'interviewer', quote: question }, { role: 'candidate', quote: answer }] }
  return {
    id, journeyId, role: 'Engineer', jd: 'Historic JD', company: '', status: 'analyzed',
    transcript: question + '\n' + answer, round: 'Round 1', createdAt: date, updatedAt: date,
    analysis: { qa_pairs: [pair], qa_analysis: [{ ...pair, summary: 'Saved feedback' }], overall_summary: 'Saved review' },
    reconstructions: { q: { conciseAnswer: 'AI_ONLY_CONTENT' } }, ...overrides,
  }
}
afterEach(() => db.closeInterviewDatabaseForTests())

test('only analyzed members with reliable raw answers are eligible and same rounds retain separate IDs', async () => {
  const journey = await db.createJourney(details)
  const foreign = await db.createJourney(details)
  const uncertain = interview('uncertain', journey.id)
  uncertain.analysis.qa_pairs[0].role_status = 'uncertain'
  const entries = [interview('one', journey.id), interview('two', journey.id),
    interview('other', foreign.id), interview('independent'), uncertain,
    interview('unfinished', journey.id, { status: 'analyzing' })]
  assert.deepEqual(journeyCoachInterviews(journey.id, entries.slice(2)), [])
  const sources = journeyCoachInterviews(journey.id, entries)
  const one = buildJourneyCoachContext(journey, sources.slice(0, 1), 'routing')
  assert.equal(one.interviews.length, 1)
  const context = buildJourneyCoachContext(journey, sources, 'routing')
  assert.deepEqual(context.interviews.map(item => [item.id, item.round]), [['two', 'Round 1'], ['one', 'Round 1']])
  assert.equal(context.journey.defaultJd, 'Current JD')
  assert.equal(context.interviews[0].jd, 'Historic JD')
  assert.equal(context.interviews[0].qa[0].feedback, 'Saved feedback')
  assert.doesNotMatch(JSON.stringify(context), /AI_ONLY_CONTENT|independent|unfinished|uncertain/)
})

test('context is deterministic, prioritizes question matches, and reports byte-budget omissions', async () => {
  const journey = await db.createJourney(details)
  const [source] = journeyCoachInterviews(journey.id, [interview('member', journey.id)])
  const qa = [
    { question: '部署', answer: '答案'.repeat(3000), feedback: '' },
    { question: 'routing', answer: 'Evidence'.repeat(1000), feedback: '' },
  ]
  const sources = Array.from({ length: 50 }, (_, i) => ({ ...source, id: String(i), qa }))
  const context = buildJourneyCoachContext(journey, sources, 'routing')
  assert.deepEqual(context, buildJourneyCoachContext(journey, sources, 'routing'))
  assert.equal(context.omitted, true)
  assert.equal(context.eligibleCount, 50)
  assert.ok(context.interviews.length > 0 && context.interviews.length < 50)
  assert.equal(context.interviews[0].qa[0].question, 'routing')
  assert.ok(new TextEncoder().encode(JSON.stringify(context)).byteLength <= JOURNEY_CONTEXT_BYTES)
})

test('membership and reanalysis version conversation history while rename preserves it', async () => {
  const journey = await db.createJourney(details)
  await db.createInterview(interview('member', journey.id))
  await db.createInterview(interview('new'))
  async function snapshot() {
    const current = await db.readJourneyCoach(journey.id)
    const evidence = journeyCoachInterviews(journey.id, current.interviews)
    return { ...current, evidence, version: await journeyContextVersion(current.journey, evidence) }
  }
  const initial = await snapshot()
  await db.saveJourneyCoachMessage(versioned(journey.id, initial.version))
  const renamed = await db.updateJourney(journey.id, { ...details, name: 'Renamed' })
  assert.equal(renamed.name, 'Renamed')
  assert.deepEqual((await snapshot()).messages, [versioned(journey.id, initial.version)])
  assert.equal((await snapshot()).version, initial.version)
  await db.assignInterviewToJourney('new', journey.id)
  const added = await snapshot()
  assert.equal(added.evidence.length, 2)
  assert.notEqual(added.version, initial.version)
  assert.equal(added.messages.filter(item => item.contextVersion === added.version).length, 0)
  const member = await db.getInterview('member')
  await db.updateInterview({ ...member, analysis: { ...member.analysis, overall_summary: 'Updated review' } })
  assert.notEqual((await snapshot()).version, added.version)
  await db.assignInterviewToJourney('member')
  assert.deepEqual((await snapshot()).evidence.map(item => item.id), ['new'])
  await db.deleteInterview('new')
  assert.equal((await snapshot()).evidence.length, 0)
})

test('v3 upgrades without rewrites, chat scopes are separate, and a concurrent late write cannot survive deletion', async () => {
  const old = await openDB('ai-interview-coach', 3, { upgrade(database) {
    const store = database.createObjectStore('interviews', { keyPath: 'id' })
    store.createIndex('journeyId', 'journeyId')
    store.createIndex('folderId', 'folderId')
    database.createObjectStore('folders', { keyPath: 'id' })
    database.createObjectStore('journeys', { keyPath: 'id' })
    database.createObjectStore('coachMessages', { keyPath: 'id' }).createIndex('interviewId', 'interviewId')
  } })
  const legacy = interview('legacy', 'legacy-journey')
  const legacyMessage = { id: 'chat', interviewId: legacy.id, role: 'user', content: 'Old interview chat', createdAt: date }
  await old.put('interviews', legacy)
  await old.put('coachMessages', legacyMessage)
  await old.put('journeys', { ...details, id: 'legacy-journey', roleKey: 'engineer', revision: 1, createdAt: date, updatedAt: date })
  old.close()

  const journey = (await db.readJourneyCoach('legacy-journey')).journey
  assert.deepEqual(await db.getInterview(legacy.id), legacy)
  const other = await db.createJourney(details)
  await db.saveJourneyCoachMessage(versioned(journey.id, 'first'))
  await db.saveJourneyCoachMessage(versioned(other.id, 'second', 'other-chat'))
  assert.deepEqual((await db.readJourneyCoach(journey.id)).messages, [versioned(journey.id, 'first')])
  const questionMessage = { ...legacyMessage, id: 'question-chat', questionKey: 'q1', content: 'Single question' }
  await db.saveCoachMessages([questionMessage])
  assert.deepEqual(await db.getCoachMessages(legacy.id), [legacyMessage])
  assert.deepEqual(await db.getCoachMessages(legacy.id, 'q1'), [questionMessage])
  assert.deepEqual(await db.getCoachMessages(legacy.id, 'q2'), [])
  const [deleted] = await Promise.allSettled([
    db.deleteJourney(journey.id),
    db.saveJourneyCoachMessage(versioned(journey.id, 'first', 'late')),
  ])
  assert.equal(deleted.status, 'fulfilled')
  await assert.rejects(db.saveJourneyCoachMessage(versioned(journey.id, 'first', 'after')), { code: 'journey_not_found' })
  assert.equal((await db.getInterview(legacy.id)).journeyId, undefined)
  assert.deepEqual(await db.getCoachMessages(legacy.id), [legacyMessage])
  assert.deepEqual(await db.getCoachMessages(legacy.id, 'q1'), [questionMessage])
  assert.equal((await db.readJourneyCoach(other.id)).messages.length, 1)
  const upgraded = await openDB('ai-interview-coach', 4)
  try {
    assert.deepEqual(await upgraded.getAllFromIndex('journeyCoachMessages', 'journeyId', journey.id), [])
  } finally { upgraded.close() }
})

test('Journey accepts eligible semantic answers with source marker and excludes uncertain answers', () => {
  const record = {
    id: 'semantic', journeyId: 'case', status: 'analyzed', createdAt: '2026-12-01',
    role: 'Engineer', round: 'First', transcript: 'Original retained transcript',
    analysis: {
      answer_source: 'semantic_v2',
      qa_pairs: [
        { question: 'Tools', answer: 'I have not used it.', role_status: 'inferred', answer_source: 'semantic_v2' },
        { question: 'Unknown', answer: 'EXCLUDED', role_status: 'uncertain', answer_source: 'semantic_v2' },
      ],
    },
  }
  const sources = journeyCoachInterviews('case', [record])
  assert.equal(sources[0].qa.length, 1)
  const context = buildJourneyCoachContext({ id: 'case', name: 'Test', role: 'Engineer', company: '', defaultJd: '' }, sources, 'Tools')
  assert.equal(context.interviews[0].qa[0].answer_source, 'semantic_v2')
  assert.equal(context.interviews[0].qa[0].answer, 'I have not used it.')
  assert.doesNotMatch(JSON.stringify(context), /EXCLUDED|Original retained transcript/)
})
