import { deleteDB, openDB, type IDBPDatabase } from 'idb'
import type { CoachMessage, Interview, InterviewFolder, InterviewJourney, JourneyCoachMessage } from './types'
import { roleKey } from '../folderWorkspaceModel.ts'

const DB_NAME = 'ai-interview-coach'
const DB_VERSION = 4
const INTERVIEWS = 'interviews'
const MESSAGES = 'coachMessages'
const FOLDERS = 'folders'
const JOURNEYS = 'journeys'
const JOURNEY_MESSAGES = 'journeyCoachMessages'
type Schema = { interviews: Interview; coachMessages: CoachMessage; folders: InterviewFolder; journeys: InterviewJourney; journeyCoachMessages: JourneyCoachMessage }
let dbPromise: Promise<IDBPDatabase<Schema>> | undefined

export type StorageNotice = 'upgrade_blocked' | 'version_changed' | 'connection_terminated'
const noticeListeners = new Set<(notice: StorageNotice) => void>()
export function subscribeStorageNotices(listener: (notice: StorageNotice) => void) {
  noticeListeners.add(listener)
  return () => { noticeListeners.delete(listener) }
}
function notify(notice: StorageNotice) {
  for (const listener of noticeListeners) { try { listener(notice) } catch { /* UI listeners cannot disrupt storage. */ } }
}
export class StorageError extends Error {
  code: string
  constructor(code: string, message: string) { super(message); this.name = 'StorageError'; this.code = code }
}

function database() {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB is unavailable in this browser.'))
  if (!dbPromise) {
    let abandoned = false
    let rejectBlocked: (error: Error) => void = () => {}
    let connection: IDBPDatabase<Schema> | undefined
    const blocked = new Promise<never>((_, reject) => { rejectBlocked = reject })
    const opening = openDB<Schema>(DB_NAME, DB_VERSION, {
      upgrade(db, _oldVersion, _newVersion, tx) {
        if (!db.objectStoreNames.contains(INTERVIEWS)) db.createObjectStore(INTERVIEWS, { keyPath: 'id' })
        if (!db.objectStoreNames.contains(MESSAGES)) {
          const store = db.createObjectStore(MESSAGES, { keyPath: 'id' })
          store.createIndex('interviewId', 'interviewId')
        }
        if (!db.objectStoreNames.contains(FOLDERS)) db.createObjectStore(FOLDERS, { keyPath: 'id' })
        if (!db.objectStoreNames.contains(JOURNEYS)) db.createObjectStore(JOURNEYS, { keyPath: 'id' })
        if (!db.objectStoreNames.contains(JOURNEY_MESSAGES)) {
          db.createObjectStore(JOURNEY_MESSAGES, { keyPath: 'id' }).createIndex('journeyId', 'journeyId')
        }
        const interviews = tx.objectStore(INTERVIEWS)
        if (!interviews.indexNames.contains('folderId')) interviews.createIndex('folderId', 'folderId')
        if (!interviews.indexNames.contains('journeyId')) interviews.createIndex('journeyId', 'journeyId')
      },
      blocked() {
        abandoned = true
        notify('upgrade_blocked')
        rejectBlocked(new StorageError('upgrade_blocked', 'Close other interview tabs, then retry.'))
      },
      blocking() { connection?.close(); dbPromise = undefined; notify('version_changed') },
      terminated() { dbPromise = undefined; notify('connection_terminated') },
    }).then((db) => { connection = db; if (abandoned) db.close(); return db })
    dbPromise = Promise.race([opening, blocked]).catch((error) => { dbPromise = undefined; throw error })
  }
  return dbPromise
}

type WriteCompletion = { done: Promise<void>; abort(): void }

async function atomic<T>(tx: WriteCompletion, write: () => Promise<T>): Promise<T> {
  // Observe completion immediately. A failed request can also reject tx.done.
  const completion = tx.done
  void completion.catch(() => {})
  try {
    const result = await write()
    await completion
    return result
  } catch (error) {
    try { tx.abort() } catch { /* The transaction may already have aborted. */ }
    await completion.catch(() => {})
    throw error
  }
}

function touchJourney(journey: InterviewJourney): InterviewJourney {
  return { ...journey, revision: journey.revision + 1, updatedAt: new Date().toISOString() }
}

function assertCompatible(interview: Interview, journey: InterviewJourney) {
  if (roleKey(interview.role) !== journey.roleKey) {
    throw new StorageError('journey_role_mismatch', '只能关联相同岗位的面试与招聘流程。')
  }
}

export async function createInterview(interview: Interview) {
  const db = await database()
  const tx = db.transaction([INTERVIEWS, FOLDERS, JOURNEYS], 'readwrite')
  return atomic(tx, async () => {
    if (interview.folderId && !await tx.objectStore(FOLDERS).get(interview.folderId)) throw missing('folder')
    if (interview.journeyId !== undefined) {
      const journeys = tx.objectStore(JOURNEYS)
      const journey = await journeys.get(interview.journeyId)
      if (!journey) throw missing('journey')
      assertCompatible(interview, journey)
      await journeys.put(touchJourney(journey))
    }
    await tx.objectStore(INTERVIEWS).add(interview)
    return interview
  })
}

export async function getInterview(id: string) { return (await database()).get(INTERVIEWS, id) }

export async function updateInterview(interview: Interview) {
  const db = await database()
  const tx = db.transaction(INTERVIEWS, 'readwrite')
  return atomic(tx, async () => {
    const current = await tx.store.get(interview.id)
    if (!current) throw missing('interview')
    const updated = { ...current, ...interview }
    // Preserve membership and independent Refinement writes during analysis.
    if (current.folderId !== undefined) updated.folderId = current.folderId
    else delete updated.folderId
    if (current.journeyId !== undefined) {
      updated.journeyId = current.journeyId
      updated.role = current.role
    } else delete updated.journeyId
    if (current.reconstructions !== undefined) updated.reconstructions = current.reconstructions
    else delete updated.reconstructions
    await tx.store.put(updated)
    return updated
  })
}

export async function listInterviews() { return (await database()).getAll(INTERVIEWS).then((items) => items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) }

export async function saveCoachMessages(messages: CoachMessage[]) {
  const db = await database()
  const tx = db.transaction([INTERVIEWS, MESSAGES], 'readwrite')
  await atomic(tx, async () => {
    for (const id of new Set(messages.map(message => message.interviewId))) {
      if (!await tx.objectStore(INTERVIEWS).get(id)) throw missing('interview')
    }
    for (const message of messages) await tx.objectStore(MESSAGES).put(message)
  })
}
export async function getCoachMessages(interviewId: string, questionKey?: string) {
  const messages = await (await database()).getAllFromIndex(MESSAGES, 'interviewId', interviewId)
  return messages.filter(message => message.questionKey === questionKey)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}
export async function deleteCoachMessages(interviewId: string) { const db = await database(); const tx = db.transaction(MESSAGES, 'readwrite'); const keys = await tx.store.index('interviewId').getAllKeys(interviewId); await Promise.all(keys.map((key) => tx.store.delete(key))); await tx.done }
async function deleteInterviewData(
  interviews: { delete(id: string): Promise<void> },
  messages: { index(name: 'interviewId'): { getAllKeys(id: string): Promise<IDBValidKey[]> }; delete(id: IDBValidKey): Promise<void> },
  id: string,
) {
  const keys = await messages.index('interviewId').getAllKeys(id)
  await Promise.all(keys.map(key => messages.delete(key)))
  await interviews.delete(id)
}

export async function deleteInterview(id: string) {
  const db = await database()
  const tx = db.transaction([INTERVIEWS, MESSAGES, JOURNEYS], 'readwrite')
  await atomic(tx, async () => {
    const interviews = tx.objectStore(INTERVIEWS)
    const interview = await interviews.get(id)
    if (interview?.journeyId) {
      const journeys = tx.objectStore(JOURNEYS)
      const journey = await journeys.get(interview.journeyId)
      if (journey) await journeys.put(touchJourney(journey))
    }
    await deleteInterviewData(interviews, tx.objectStore(MESSAGES), id)
  })
}
export async function closeInterviewDatabaseForTests() { await dbPromise?.then((db) => db.close()); dbPromise = undefined; await deleteDB(DB_NAME) }

function folderName(name: string) {
  const trimmed = name.trim()
  if (!trimmed) throw new StorageError('invalid_name', 'Folder name cannot be empty.')
  return trimmed
}
function missing(kind: string) { return new StorageError(`${kind}_not_found`, `${kind} does not exist.`) }
function checkUnique(folders: InterviewFolder[], name: string, except?: string) {
  if (folders.some((folder) => folder.id !== except && folder.name.toLowerCase() === name.toLowerCase())) {
    throw new StorageError('duplicate_name', 'A folder with this name already exists.')
  }
}
export async function createFolder(name: string): Promise<InterviewFolder> {
  name = folderName(name)
  const db = await database(); const tx = db.transaction(FOLDERS, 'readwrite')
  const folders = await tx.store.getAll()
  try { checkUnique(folders, name) } catch (error) { await tx.done; throw error }
  const now = new Date().toISOString()
  const folder = { id: crypto.randomUUID(), name, createdAt: now, updatedAt: now }
  await tx.store.add(folder); await tx.done; return folder
}
export async function listFolders(): Promise<InterviewFolder[]> {
  return (await database()).getAll(FOLDERS).then((folders) => folders.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)))
}
export async function renameFolder(id: string, name: string): Promise<InterviewFolder> {
  name = folderName(name)
  const db = await database(); const tx = db.transaction(FOLDERS, 'readwrite')
  const folders = await tx.store.getAll(); const folder = folders.find((item) => item.id === id)
  try { if (!folder) throw missing('folder'); checkUnique(folders, name, id) } catch (error) { await tx.done; throw error }
  const updated = { ...folder!, name, updatedAt: new Date().toISOString() }
  await tx.store.put(updated); await tx.done; return updated
}
export async function assignInterviewToFolder(interviewId: string, folderId?: string): Promise<Interview> {
  const db = await database(); const tx = db.transaction([INTERVIEWS, FOLDERS], 'readwrite')
  const interview = await tx.objectStore(INTERVIEWS).get(interviewId)
  const folder = folderId === undefined ? undefined : await tx.objectStore(FOLDERS).get(folderId)
  if (!interview || (folderId !== undefined && !folder)) { await tx.done; throw missing(!interview ? 'interview' : 'folder') }
  const updated = { ...interview }
  if (folderId === undefined) delete updated.folderId
  else updated.folderId = folderId
  await tx.objectStore(INTERVIEWS).put(updated); await tx.done; return updated
}
export async function deleteFolder(id: string): Promise<void> {
  const db = await database(); const tx = db.transaction([INTERVIEWS, FOLDERS], 'readwrite')
  if (!await tx.objectStore(FOLDERS).get(id)) { await tx.done; throw missing('folder') }
  const interviews = await tx.objectStore(INTERVIEWS).index('folderId').getAll(id)
  for (const interview of interviews) { delete interview.folderId; await tx.objectStore(INTERVIEWS).put(interview) }
  await tx.objectStore(FOLDERS).delete(id); await tx.done
}
export async function listInterviewsByFolder(folderId?: string): Promise<Interview[]> {
  const db = await database()
  if (folderId !== undefined && !await db.get(FOLDERS, folderId)) throw missing('folder')
  return (await listInterviews()).filter((interview) => folderId === undefined ? !interview.folderId : interview.folderId === folderId)
}

export async function saveReconstruction(id: string, result: import('./types').ReconstructionResult) {
  const db = await database()
  const tx = db.transaction(INTERVIEWS, 'readwrite')
  const record = await tx.store.get(id)
  if (!record) throw missing('interview')
  record.reconstructions = { ...record.reconstructions, [result.questionId]: result }
  await tx.store.put(record)
  await tx.done
}

type JourneyDetails = Pick<InterviewJourney, 'name' | 'company' | 'defaultJd'>

function journeyDetails(details: JourneyDetails): JourneyDetails {
  const name = details.name.trim()
  if (!name) throw new StorageError('invalid_name', '请填写招聘流程名称。')
  return { name, company: details.company.trim(), defaultJd: details.defaultJd }
}

export async function createJourney(details: JourneyDetails & { role: string }, interviewId?: string) {
  const role = details.role.trim()
  if (!role) throw new StorageError('invalid_role', '请填写所属岗位。')
  const now = new Date().toISOString()
  const journey: InterviewJourney = {
    ...journeyDetails(details), id: crypto.randomUUID(), role, roleKey: roleKey(role),
    revision: 1, createdAt: now, updatedAt: now,
  }
  const db = await database()
  const tx = db.transaction([INTERVIEWS, JOURNEYS], 'readwrite')
  return atomic(tx, async () => {
    const journeys = tx.objectStore(JOURNEYS)
    if (interviewId !== undefined) {
      const interviews = tx.objectStore(INTERVIEWS)
      const interview = await interviews.get(interviewId)
      if (!interview) throw missing('interview')
      assertCompatible(interview, journey)
      if (interview.journeyId) {
        const previous = await journeys.get(interview.journeyId)
        if (previous) await journeys.put(touchJourney(previous))
      }
      await interviews.put({ ...interview, journeyId: journey.id })
    }
    await journeys.add(journey)
    return journey
  })
}

export async function updateJourney(id: string, details: JourneyDetails) {
  const changes = journeyDetails(details)
  const db = await database()
  const tx = db.transaction(JOURNEYS, 'readwrite')
  return atomic(tx, async () => {
    const journey = await tx.store.get(id)
    if (!journey) throw missing('journey')
    const updated = touchJourney({ ...journey, ...changes })
    await tx.store.put(updated)
    return updated
  })
}

export async function readJourneyWorkspace() {
  const db = await database()
  const tx = db.transaction([INTERVIEWS, JOURNEYS], 'readonly')
  const [interviews, journeys] = await Promise.all([
    tx.objectStore(INTERVIEWS).getAll(), tx.objectStore(JOURNEYS).getAll(), tx.done,
  ])
  return {
    interviews: interviews.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    journeys: journeys.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)),
  }
}

export async function assignInterviewToJourney(interviewId: string, journeyId?: string) {
  const db = await database()
  const tx = db.transaction([INTERVIEWS, JOURNEYS], 'readwrite')
  return atomic(tx, async () => {
    const interviews = tx.objectStore(INTERVIEWS)
    const journeys = tx.objectStore(JOURNEYS)
    const interview = await interviews.get(interviewId)
    if (!interview) throw missing('interview')
    if (interview.journeyId === journeyId) return interview
    if (journeyId !== undefined) {
      const next = await journeys.get(journeyId)
      if (!next) throw missing('journey')
      assertCompatible(interview, next)
      await journeys.put(touchJourney(next))
    }
    if (interview.journeyId) {
      const previous = await journeys.get(interview.journeyId)
      if (previous) await journeys.put(touchJourney(previous))
    }
    if (journeyId === undefined) delete interview.journeyId
    else interview.journeyId = journeyId
    await interviews.put(interview)
    return interview
  })
}

export async function readJourneyCoach(id: string) {
  const db = await database()
  const tx = db.transaction([JOURNEYS, INTERVIEWS, JOURNEY_MESSAGES])
  const [journey, interviews, messages] = await Promise.all([
    tx.objectStore(JOURNEYS).get(id),
    tx.objectStore(INTERVIEWS).index('journeyId').getAll(id),
    tx.objectStore(JOURNEY_MESSAGES).index('journeyId').getAll(id),
  ])
  await tx.done
  if (!journey) throw missing('journey')
  messages.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  return { journey, interviews, messages }
}

export async function saveJourneyCoachMessage(message: JourneyCoachMessage) {
  const db = await database()
  const tx = db.transaction([JOURNEYS, JOURNEY_MESSAGES], 'readwrite')
  await atomic(tx, async () => {
    if (!await tx.objectStore(JOURNEYS).get(message.journeyId)) throw missing('journey')
    await tx.objectStore(JOURNEY_MESSAGES).add(message)
  })
}

export async function deleteJourney(id: string, deleteInterviews = false, expectedRevision?: number) {
  const db = await database()
  const tx = db.transaction([INTERVIEWS, MESSAGES, JOURNEYS, JOURNEY_MESSAGES], 'readwrite')
  return atomic(tx, async () => {
    const journeys = tx.objectStore(JOURNEYS)
    const journey = await journeys.get(id)
    if (!journey) throw missing('journey')
    if (expectedRevision !== undefined && expectedRevision !== journey.revision) {
      throw new StorageError('journey_changed', '招聘流程已变化，请刷新后确认删除。')
    }
    const interviews = tx.objectStore(INTERVIEWS)
    const messages = tx.objectStore(MESSAGES)
    const members = await interviews.index('journeyId').getAll(id)
    for (const interview of members) {
      if (deleteInterviews) await deleteInterviewData(interviews, messages, interview.id)
      else {
        delete interview.journeyId
        await interviews.put(interview)
      }
    }
    const chat = tx.objectStore(JOURNEY_MESSAGES)
    for (const key of await chat.index('journeyId').getAllKeys(id)) await chat.delete(key)
    await journeys.delete(id)
    return deleteInterviews ? members.map(interview => interview.id) : []
  })
}
