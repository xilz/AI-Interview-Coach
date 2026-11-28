import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { openDB } from 'idb'
import * as db from '../src/storage/db.ts'
import { persistAnalysis } from '../src/storage/analysis.ts'
import { persistTranscribedInterview } from '../src/storage/upload.ts'
import { loadInterviewReview } from '../src/storage/recovery.ts'
import { clearLegacyInterviewCopies } from '../src/storage/migrate.ts'
import { journeyUploadDefaults } from '../src/journeyModel.ts'

const dbName = 'ai-interview-coach'
const date = '2026-01-01T00:00:00.000Z'
const interview = (id, fields = {}) => ({
  id, role: 'Engineer', company: 'Original company', jd: 'Original JD', round: 'Round 1',
  transcript: 'Stored transcript', status: 'transcribed', createdAt: date, updatedAt: date,
  ...fields,
})
const message = id => ({ id: `msg-${id}`, interviewId: id, role: 'user', content: 'Follow-up', createdAt: date })
const journeyDetails = { name: 'Hiring flow', company: 'Acme', role: 'Engineer', defaultJd: 'Journey JD' }

afterEach(async () => { await db.closeInterviewDatabaseForTests() })

test('v2 to current version adds Journey store and sparse index without rewriting interviews, folders or Coach', async () => {
  const old = await openDB(dbName, 2, { upgrade(database) {
    database.createObjectStore('interviews', { keyPath: 'id' }).createIndex('folderId', 'folderId')
    database.createObjectStore('coachMessages', { keyPath: 'id' }).createIndex('interviewId', 'interviewId')
    database.createObjectStore('folders', { keyPath: 'id' })
  } })
  const folder = { id: 'folder', name: 'Legacy', createdAt: date, updatedAt: date }
  const record = interview('old', { folderId: folder.id, analysis: { overall_summary: 'Existing summary' }, status: 'analyzed', reconstructions: { q: { conciseAnswer: 'Existing answer' } } })
  await old.put('folders', folder)
  await old.put('interviews', record)
  await old.put('coachMessages', message(record.id))
  old.close()

  assert.deepEqual(await db.readJourneyWorkspace(), { interviews: [record], journeys: [] })
  assert.deepEqual(await loadInterviewReview(record.id), record)
  assert.deepEqual(await db.getCoachMessages(record.id), [message(record.id)])
  assert.deepEqual(await db.listFolders(), [folder])
  const upgraded = await openDB(dbName, 4)
  try {
    assert.ok(upgraded.objectStoreNames.contains('journeys'))
    const index = upgraded.transaction('interviews').store.index('journeyId')
    assert.equal(index.unique, false)
    assert.equal(await index.count(), 0)
  } finally { upgraded.close() }
})

test('creation from an existing record is atomic, same company and role can have independent flows', async () => {
  const source = interview('old', { role: ' engineer ', round: 'Final Round' })
  await db.createInterview(source)
  const first = await db.createJourney(journeyDetails, source.id)
  const second = await db.createJourney(journeyDetails)
  assert.notEqual(first.id, second.id)
  assert.deepEqual(await db.getInterview(source.id), { ...source, journeyId: first.id })
  await assert.rejects(db.createJourney({ ...journeyDetails, role: 'Other' }, source.id), { code: 'journey_role_mismatch' })
  await assert.rejects(db.createJourney(journeyDetails, 'missing'), { code: 'interview_not_found' })
  await assert.rejects(db.createJourney({ ...journeyDetails, name: ' ' }), { code: 'invalid_name' })
  const edited = await db.updateJourney(first.id, { name: ' Renamed ', company: ' New Company ', defaultJd: 'New default' })
  assert.equal(edited.name, 'Renamed')
  assert.equal(edited.company, 'New Company')
  assert.equal(edited.revision, first.revision + 1)
  assert.equal(edited.createdAt, first.createdAt)
  assert.deepEqual(await db.getInterview(source.id), { ...source, journeyId: first.id })
  const refreshed = await db.readJourneyWorkspace()
  assert.equal(refreshed.journeys.length, 2)
  assert.equal(refreshed.journeys.find(journey => journey.id === first.id).defaultJd, 'New default')

  const third = await db.createJourney(journeyDetails, source.id)
  const afterMove = await db.readJourneyWorkspace()
  assert.equal(afterMove.journeys.find(journey => journey.id === first.id).revision, edited.revision + 1)
  assert.deepEqual(await db.getInterview(source.id), { ...source, journeyId: third.id })
})

test('upload defaults, failed transcription and retry from a persisted transcript preserve Journey and JD snapshot', async () => {
  const journey = await db.createJourney(journeyDetails)
  const earlier = interview('earlier', { round: 'Round 3', journeyId: journey.id })
  await db.createInterview(earlier)
  const defaults = journeyUploadDefaults(journey, [earlier, interview('other', { round: 'Final Round' })])
  assert.deepEqual(defaults, { role: 'Engineer', company: 'Acme', jd: 'Journey JD', round: 'Round 4' })
  assert.equal(journeyUploadDefaults(journey, [{ ...earlier, round: 'Final Round' }]).round, 'Other')

  const draft = interview('upload', { ...defaults, round: 'Round 3', journeyId: journey.id })
  await assert.rejects(persistTranscribedInterview({ ...draft, transcript: ' ' }), /successful transcript/)
  assert.equal(await db.getInterview(draft.id), undefined)
  assert.equal((await db.readJourneyWorkspace()).journeys[0].revision, journey.revision + 1)
  await assert.rejects(persistTranscribedInterview({ ...draft, journeyId: 'missing' }), { code: 'journey_not_found' })

  await persistTranscribedInterview(draft)
  const restored = await loadInterviewReview(draft.id)
  await db.updateInterview({ ...restored, status: 'analysis_failed', error: 'Synthetic provider failure' })
  assert.equal((await loadInterviewReview(draft.id)).journeyId, journey.id)
  await db.updateJourney(journey.id, { ...journey, defaultJd: 'Future uploads' })
  await db.saveReconstruction(draft.id, { questionId: 'q', conciseAnswer: 'Retain during retry' })
  await persistAnalysis(restored, { overall_summary: 'Recovered from stored transcript' })
  const saved = await loadInterviewReview(draft.id)
  assert.equal(saved.status, 'analyzed')
  assert.equal(saved.journeyId, journey.id)
  assert.equal(saved.jd, 'Journey JD')
  assert.equal(saved.round, 'Round 3')
  assert.equal(saved.reconstructions.q.conciseAnswer, 'Retain during retry')
})

test('move in, cross-Journey and move out validate role, update revisions and survive stale analysis', async () => {
  const a = await db.createJourney(journeyDetails)
  const b = await db.createJourney({ ...journeyDetails, name: 'Second' })
  const incompatible = await db.createJourney({ ...journeyDetails, role: 'Data Analyst' })
  const record = interview('member')
  await db.createInterview(record)
  await assert.rejects(db.assignInterviewToJourney(record.id, incompatible.id), { code: 'journey_role_mismatch' })
  await db.assignInterviewToJourney(record.id, a.id)
  const stale = await db.getInterview(record.id)
  await db.assignInterviewToJourney(record.id, b.id)
  await persistAnalysis(stale, { overall_summary: 'Saved while moving' })
  const moved = await db.getInterview(record.id)
  assert.equal(moved.journeyId, b.id)
  assert.equal(moved.jd, record.jd)
  await db.assignInterviewToJourney(record.id)
  await db.updateInterview(moved)
  assert.equal((await db.getInterview(record.id)).journeyId, undefined)
  const { journeys } = await db.readJourneyWorkspace()
  assert.equal(journeys.find(journey => journey.id === a.id).revision, a.revision + 2)
  assert.equal(journeys.find(journey => journey.id === b.id).revision, b.revision + 2)
})

test('default deletion unlinks every member and keeps Review, Refinement and Coach', async () => {
  const journey = await db.createJourney(journeyDetails)
  const rows = ['a', 'b'].map(id => interview(id, { analysis: { qa_analysis: [] }, reconstructions: { q: 'saved' } }))
  for (const row of rows) await db.createInterview({ ...row, journeyId: journey.id })
  await db.saveCoachMessages(rows.map(row => message(row.id)))
  assert.deepEqual(await db.deleteJourney(journey.id), [])
  assert.equal((await db.readJourneyWorkspace()).journeys.length, 0)
  for (const row of rows) {
    assert.deepEqual(await loadInterviewReview(row.id), row)
    assert.deepEqual(await db.getCoachMessages(row.id), [message(row.id)])
  }
})

test('explicit deletion cleans all child data and rejects late writes; stale confirmations do not delete', async () => {
  const journey = await db.createJourney(journeyDetails)
  const stale = interview('a', { journeyId: journey.id, reconstructions: { q: 'saved' } })
  await db.createInterview(stale)
  await db.createInterview(interview('b', { journeyId: journey.id }))
  await db.createInterview(interview('independent'))
  await db.saveCoachMessages(['a', 'b', 'independent'].map(message))
  await assert.rejects(db.deleteJourney(journey.id, true, journey.revision), { code: 'journey_changed' })
  const { journeys: [current] } = await db.readJourneyWorkspace()
  assert.deepEqual(await db.deleteJourney(journey.id, true, current.revision), ['a', 'b'])
  assert.deepEqual((await db.listInterviews()).map(row => row.id), ['independent'])
  assert.deepEqual(await db.getCoachMessages('a'), [])
  assert.deepEqual(await db.getCoachMessages('b'), [])
  assert.deepEqual(await db.getCoachMessages('independent'), [message('independent')])
  await assert.rejects(db.updateInterview(stale), { code: 'interview_not_found' })
  await assert.rejects(db.saveCoachMessages([message('a')]), { code: 'interview_not_found' })
  await assert.rejects(db.saveReconstruction('a', { questionId: 'q' }), { code: 'interview_not_found' })
})

test('an injected cascade failure rolls back previous member and Coach deletions', async () => {
  const journey = await db.createJourney(journeyDetails)
  for (const id of ['a', 'b']) await db.createInterview(interview(id, { journeyId: journey.id }))
  await db.saveCoachMessages(['a', 'b'].map(message))
  const original = IDBObjectStore.prototype.delete
  IDBObjectStore.prototype.delete = function (id) {
    if (this.name === 'interviews' && id === 'b') throw new Error('Synthetic failure after earlier deletes')
    return original.call(this, id)
  }
  try {
    await assert.rejects(db.deleteJourney(journey.id, true), /Synthetic failure/)
  } finally {
    IDBObjectStore.prototype.delete = original
  }
  assert.equal((await db.readJourneyWorkspace()).journeys[0].revision, journey.revision + 2)
  for (const id of ['a', 'b']) {
    assert.equal((await db.getInterview(id)).journeyId, journey.id)
    assert.deepEqual(await db.getCoachMessages(id), [message(id)])
  }
  await db.deleteInterview('a')
  assert.equal(await db.getInterview('a'), undefined)
  assert.deepEqual(await db.getCoachMessages('a'), [])
  assert.equal((await db.getInterview('b')).journeyId, journey.id)
  assert.equal((await db.readJourneyWorkspace()).journeys[0].revision, journey.revision + 3)
})

test('deletion removes only matching tab-local legacy copies', async () => {
  const data = new Map([['interviewData', JSON.stringify(interview('removed'))], ['interviewAnalysis', JSON.stringify(interview('retained'))]])
  const storage = { getItem: key => data.get(key), removeItem: key => data.delete(key) }
  await clearLegacyInterviewCopies(['removed'], storage)
  assert.equal(data.has('interviewData'), false)
  assert.equal(JSON.parse(data.get('interviewAnalysis')).id, 'retained')
})
