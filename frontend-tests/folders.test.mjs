import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { openDB } from 'idb'
import * as db from '../src/storage/db.ts'
import { persistAnalysis } from '../src/storage/analysis.ts'
import { migrateLegacyInterview } from '../src/storage/migrate.ts'
const name = 'ai-interview-coach'
const record = (id='a') => ({id, role:'Engineer',company:'A',round:'First',jd:'JD A', transcript:'answer',status:'transcribed',createdAt:'2026-01-01',updatedAt:'2026-01-01'})
afterEach(async()=> { await db.closeInterviewDatabaseForTests() })
async function seedV1() {
 const old = await openDB(name,1,{upgrade(d){d.createObjectStore('interviews',{keyPath:'id'});const s=d.createObjectStore('coachMessages',{keyPath:'id'});s.createIndex('interviewId','interviewId')}})
 await old.put('interviews',record()); await old.put('coachMessages',{id:'m',interviewId:'a',role:'user',content:'question',createdAt:'2026-01-01'})
 return old
}
test('v1 upgrade preserves complete records and messages; old records are unclassified',async()=>{
 const old=await seedV1();old.close()
 assert.deepEqual(await db.getInterview('a'),record())
 assert.equal((await db.getCoachMessages('a'))[0].id,'m')
 assert.equal((await db.listInterviewsByFolder()).length,1)
 const raw=await openDB(name,3);assert.ok(raw.objectStoreNames.contains('folders'));assert.equal(raw.transaction('interviews').store.index('folderId').unique,false);raw.close()
})
test('folder CRUD trims names, rejects empty and case-insensitive duplicate names',async()=>{
 await assert.rejects(db.createFolder('  '),{code:'invalid_name'})
 const a=await db.createFolder(' Frontend ');assert.equal(a.name,'Frontend')
 await assert.rejects(db.createFolder('frontend'),{code:'duplicate_name'})
 const b=await db.createFolder('Data')
 await assert.rejects(db.renameFolder(b.id,' FRONTEND '),{code:'duplicate_name'})
 assert.equal((await db.renameFolder(a.id,' Web ')).name,'Web')
 assert.equal((await db.listFolders()).length,2)
 await assert.rejects(db.renameFolder('absent','X'),{code:'folder_not_found'})
})
test('assign, move, unassign and delete preserve all interview fields and Coach messages',async()=>{
 const a=await db.createFolder('A'),b=await db.createFolder('B');await db.createInterview(record());await db.createInterview({...record('b'),company:'B',round:'Final',jd:'JD B'})
 await db.saveCoachMessages([{id:'m',interviewId:'a',role:'user',content:'Q',createdAt:'2026-01-01'}])
 await db.assignInterviewToFolder('a',a.id);await db.assignInterviewToFolder('b',a.id)
 assert.equal((await db.listInterviewsByFolder(a.id)).length,2)
 await db.assignInterviewToFolder('a',b.id);assert.equal((await db.listInterviewsByFolder(a.id)).length,1)
 await db.assignInterviewToFolder('a');assert.equal((await db.getInterview('a')).folderId,undefined)
 await db.assignInterviewToFolder('a',a.id);await db.deleteFolder(a.id)
 assert.deepEqual(await db.getInterview('a'),record());assert.equal((await db.getCoachMessages('a')).length,1)
 assert.equal((await db.listInterviews()).length,2)
 await assert.rejects(db.assignInterviewToFolder('a','absent'),{code:'folder_not_found'})
 await assert.rejects(db.assignInterviewToFolder('absent',b.id),{code:'interview_not_found'})
 await assert.rejects(db.deleteFolder('absent'),{code:'folder_not_found'})
})
test('analysis and stale retry updates preserve latest folder membership',async()=>{
 await db.createInterview(record());const f=await db.createFolder('F');await db.assignInterviewToFolder('a',f.id)
 assert.equal((await persistAnalysis(record(),{qa_analysis:[]})).folderId,f.id);assert.equal((await db.getInterview('a')).folderId,f.id)
 await db.updateInterview({...record(),status:'analysis_failed'});assert.equal((await db.getInterview('a')).folderId,f.id)
 await db.assignInterviewToFolder('a');await db.updateInterview({...record(),folderId:f.id});assert.equal((await db.getInterview('a')).folderId,undefined)
})
test('legacy session migration preserves existing folder membership',async()=>{
 await db.createInterview(record());const f=await db.createFolder('F');await db.assignInterviewToFolder('a',f.id)
 const values=new Map([['interviewData',JSON.stringify(record())]])
 await migrateLegacyInterview({getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)})
 assert.equal((await db.getInterview('a')).folderId,f.id)
})
test('blocked upgrade rejects safely and can retry after old tab closes',async()=>{
 const old=await seedV1();const notices=[];const off=db.subscribeStorageNotices(n=>notices.push(n))
 await assert.rejects(db.listFolders(),{code:'upgrade_blocked'})
 assert.ok(notices.includes('upgrade_blocked'));old.close()
 assert.equal((await db.listInterviews()).length,1);off()
})
test('versionchange closes cached connection and notifies consumer',async()=>{
 await db.listFolders();const notices=[];const off=db.subscribeStorageNotices(n=>notices.push(n))
 const newer=await openDB(name,4);assert.ok(notices.includes('version_changed'));newer.close();off()
})
test('aborted upgrade rolls back added store and index with old data intact',async()=>{
 const old=await seedV1();old.close()
 await assert.rejects(openDB(name,2,{upgrade(d,_o,_n,tx){d.createObjectStore('folders',{keyPath:'id'});tx.objectStore('interviews').createIndex('folderId','folderId');void tx.done.catch(()=>{});tx.abort()}}))
 const raw=await openDB(name,1);assert.equal(raw.objectStoreNames.contains('folders'),false);assert.equal(raw.transaction('interviews').store.indexNames.contains('folderId'),false);assert.deepEqual(await raw.get('interviews','a'),record());raw.close()
 assert.equal((await db.getCoachMessages('a'))[0].id,'m')
})
