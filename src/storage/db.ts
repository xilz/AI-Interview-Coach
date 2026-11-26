import { deleteDB, openDB, type IDBPDatabase } from 'idb'
import type { CoachMessage, Interview, InterviewFolder } from './types'

const DB_NAME = 'ai-interview-coach'
const DB_VERSION = 2
const INTERVIEWS = 'interviews'
const MESSAGES = 'coachMessages'
const FOLDERS = 'folders'
type Schema = { interviews: Interview; coachMessages: CoachMessage; folders: InterviewFolder }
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
        const interviews = tx.objectStore(INTERVIEWS)
        if (!interviews.indexNames.contains('folderId')) interviews.createIndex('folderId', 'folderId')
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

export async function createInterview(interview: Interview) {
  const db = await database(); const tx = db.transaction([INTERVIEWS, FOLDERS], 'readwrite')
  if (interview.folderId && !await tx.objectStore(FOLDERS).get(interview.folderId)) {
    await tx.done; throw missing('folder')
  }
  await tx.objectStore(INTERVIEWS).add(interview); await tx.done; return interview
}
export async function getInterview(id: string) { return (await database()).get(INTERVIEWS, id) }
export async function updateInterview(interview: Interview) {
  const db = await database()
  const tx = db.transaction(INTERVIEWS, 'readwrite')
  const current = await tx.store.get(interview.id)
  // Folder membership is owned by assignInterviewToFolder, including concurrent moves.
  const updated = { ...interview }
  if (current) {
    if (current.folderId) updated.folderId = current.folderId
    else delete updated.folderId
  }
  await tx.store.put(updated); await tx.done; return updated
}
export async function listInterviews() { return (await database()).getAll(INTERVIEWS).then((items) => items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) }
export async function saveCoachMessages(messages: CoachMessage[]) { const db = await database(); const tx = db.transaction(MESSAGES, 'readwrite'); for (const message of messages) await tx.store.put(message); await tx.done }
export async function getCoachMessages(interviewId: string) { return (await database()).getAllFromIndex(MESSAGES, 'interviewId', interviewId).then((messages) => messages.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))) }
export async function deleteCoachMessages(interviewId: string) { const db = await database(); const tx = db.transaction(MESSAGES, 'readwrite'); const keys = await tx.store.index('interviewId').getAllKeys(interviewId); await Promise.all(keys.map((key) => tx.store.delete(key))); await tx.done }
export async function deleteInterview(id: string) { const db = await database(); const tx = db.transaction([INTERVIEWS, MESSAGES], 'readwrite'); const keys = await tx.objectStore(MESSAGES).index('interviewId').getAllKeys(id); await Promise.all(keys.map((key) => tx.objectStore(MESSAGES).delete(key))); await tx.objectStore(INTERVIEWS).delete(id); await tx.done }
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
