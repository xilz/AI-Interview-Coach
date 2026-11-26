import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { roleGroups, roleKey, filterRoleInterviews, storageNoticeText } from '../src/folderWorkspaceModel.ts'
import * as db from '../src/storage/db.ts'
import { persistTranscribedInterview } from '../src/storage/upload.ts'
import { readFile, writeFile, unlink } from 'node:fs/promises'
import ts from 'typescript'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
const record = id => ({ id, role:'PM', company:'Acme', round:'Final', jd:'JD', transcript:'answer', status:'transcribed', createdAt:'2026-01-01', updatedAt:'2026-01-01' })
afterEach(async()=>db.closeInterviewDatabaseForTests())
test('role derived archive groups uploads and legacy records without folder writes',async()=>{
 await persistTranscribedInterview({...record('a'),role:' AI Product Manager '})
 await db.createInterview({...record('b'),role:'ai product manager',company:'Other',jd:'Other JD',round:'First'})
 await db.createInterview({...record('c'),role:'Frontend Engineer'})
 await db.createInterview({...record('legacy'),role:' '})
 const rows=await db.listInterviews();const groups=roleGroups(rows)
 assert.equal(groups.length,2);assert.equal(groups.find(g=>g.key==='ai product manager').count,2)
 assert.equal(groups.find(g=>g.key==='ai product manager').name,'AI Product Manager')
 assert.equal(filterRoleInterviews(rows,'').length,1);assert.equal(filterRoleInterviews(rows).length,4)
 assert.equal(filterRoleInterviews(rows,'ai product manager').length,2)
 assert.deepEqual(roleGroups(await db.listInterviews()),groups)
 assert.deepEqual(roleGroups([...rows].reverse()),groups)
 assert.equal((await db.getInterview('a')).folderId,undefined)
 assert.equal(roleKey(undefined),'')
})
test('counts ignore manual folders and preserve descending time',()=>{
 const rows=[{...record('old'),role:'PM',folderId:'ignored',updatedAt:'2025-01-01'},{...record('new'),role:'pm',updatedAt:'2026-01-01'}]
 assert.equal(roleGroups(rows)[0].count,2)
 assert.deepEqual(filterRoleInterviews(rows,'pm').map(i=>i.id),['new','old'])
 assert.deepEqual(roleGroups([]),[])
 for(const code of ['upgrade_blocked','version_changed','connection_terminated']) assert.ok(storageNoticeText(code).length>10)
})
test('actual library renders navigation, counts, empty state and no manual controls',async()=>{
 const source=await readFile(new URL('../src/folderWorkspace.tsx',import.meta.url),'utf8')
 const output=ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace("'./storageRefresh'", "'../src/storageRefresh.ts'").replace("'./storage/db'","'../src/storage/db.ts'").replace("'./folderWorkspaceModel'","'../src/folderWorkspaceModel.ts'")
 const path=new URL('./.folder-ui-test.mjs',import.meta.url)
 try {
  await writeFile(path,output)
  const { InterviewHistoryView, FolderNavigationView }=await import(path.href)
  const render=props=>renderToStaticMarkup(React.createElement(MemoryRouter,null,React.createElement(InterviewHistoryView,props)))
  const html=render({interviews:[{...record('a'),role:'真实方向'}, {...record('old'),role:''}],selection:'真实方向'})
  assert.match(html,/真实方向/);assert.doesNotMatch(html,/role-groups|岗位方向|自动按岗位归档|Uncategorized/)
  const nav=renderToStaticMarkup(React.createElement(MemoryRouter,null,React.createElement(FolderNavigationView,{interviews:[record('a')],selection:'pm'})))
  assert.match(nav,/All Interviews/);assert.match(nav,/folder-item selected/);assert.match(nav,/history\?role=pm/)
  assert.match(html,/interview\/a/);assert.doesNotMatch(html,/interview\/old/)
  assert.doesNotMatch(html,/创建文件夹|重命名|删除文件夹|移动到文件夹|<select|<form/)
  assert.match(render({interviews:[]}),/你的下一次复盘/)
  assert.match(render({interviews:[],loading:true}),/正在读取/)
  assert.match(render({interviews:[],error:'failed'}),/历史记录暂不可用/)
 } finally { await unlink(path).catch(()=>{}) }
})
