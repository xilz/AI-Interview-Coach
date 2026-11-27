import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { roleGroups, roleKey, filterRoleInterviews, storageNoticeText } from '../src/folderWorkspaceModel.ts'
import * as db from '../src/storage/db.ts'
import { persistTranscribedInterview } from '../src/storage/upload.ts'
import { createServer } from 'vite'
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
test('actual history and Journey render links, hierarchy, existing summaries and management', async () => {
  const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom' })
  try {
    const { InterviewHistoryView, FolderNavigationView } = await vite.ssrLoadModule('/src/folderWorkspace.tsx')
    const { JourneyOverview } = await vite.ssrLoadModule('/src/InterviewJourney.tsx')
    const { UploadRoute } = await vite.ssrLoadModule('/src/App.tsx')
    const { WorkspaceContext } = await vite.ssrLoadModule('/src/workspaceContext.ts')
    const { Routes, Route } = await import('react-router-dom')
    const h = React.createElement
    const render = props => renderToStaticMarkup(h(MemoryRouter, null, h(InterviewHistoryView, props)))
    const oldRecords = [{ ...record('a'), role: '真实方向' }, { ...record('old'), role: '' }]
    const html = render({ interviews: oldRecords, selection: '真实方向' })
    assert.match(html, /真实方向/)
    assert.doesNotMatch(html, /role-groups|岗位方向|自动按岗位归档|Uncategorized/)
    assert.match(html, /interview\/a/)
    assert.doesNotMatch(html, /interview\/old/)
    assert.match(render({ interviews: [] }), /还没有面试记录/)
    assert.match(render({ interviews: [], loading: true }), /正在读取/)
    assert.match(render({ interviews: [], error: 'failed' }), /历史记录暂不可用/)

    const journey = { id: 'flow', name: '前端春季流程', role: 'PM', roleKey: 'pm', company: 'Acme', defaultJd: '流程 JD', revision: 1, createdAt: '2026-01-01', updatedAt: '2026-01-01' }
    const journeys = [journey, { ...journey, id: 'empty', role: 'Frontend', roleKey: 'frontend' }]
    const nav = renderToStaticMarkup(h(MemoryRouter, null, h(FolderNavigationView, { interviews: [record('a')], journeys, selection: 'pm' })))
    assert.match(nav, /All Interviews/)
    assert.doesNotMatch(nav, /Uncategorized/)
    assert.match(render({ interviews: oldRecords }), /interview\/old/)
    assert.match(nav, /folder-item selected/)
    assert.match(nav, /history\?role=pm/)
    assert.match(nav, /history\?role=frontend/)

    const interviews = [{ ...record('a'), status: 'analyzing' }, { ...record('in-flow'), journeyId: 'flow', analysis: { overall_summary: '已保存摘要' } }]
    const refresh = async () => {}
    const workspace = { journeys, interviews, refresh, loading: false, error: '', notice: '' }
    const renderInWorkspace = (child, path) => renderToStaticMarkup(h(MemoryRouter, { initialEntries: [path] },
      h(WorkspaceContext.Provider, { value: workspace }, child)))
    const history = renderInWorkspace(h(InterviewHistoryView, { ...workspace, selection: 'pm' }), '/history?role=pm')
    assert.match(history, /新建流程/)
    assert.match(history, /从此面试创建流程/)
    assert.match(history, /journey\/flow/)
    assert.match(history, /interview\/a/)
    assert.match(history, /待继续分析/)
    assert.match(history, /popover="auto"/)
    assert.match(history, /upload\?role=PM/)
    assert.doesNotMatch(history, /分析中|<form/)

    assert.doesNotMatch(history, /interview\/in-flow|journey\/empty/)

    const overview = renderInWorkspace(h(Routes, null, h(Route, { path: '/journey/:id', element: h(JourneyOverview) })), '/journey/flow')
    assert.match(overview, /前端春季流程/)
    assert.match(overview, /流程 JD/)
    assert.match(overview, /本场面试 JD/)
    assert.match(overview, /已保存摘要/)
    assert.match(overview, /interview\/in-flow/)
    assert.match(overview, /upload\?journey=flow/)
    assert.match(overview, /processing\?interview=in-flow/)
    assert.doesNotMatch(overview, /type="checkbox" checked/)

    const upload = renderInWorkspace(h(UploadRoute), '/upload?journey=flow')
    assert.match(upload, /id="upload-journey"/)
    assert.match(upload, /value="flow" selected=""/)
    assert.match(upload, /id="company"[^>]*value="Acme"/)
    assert.match(upload, /id="jd"[^>]*>流程 JD<\/textarea>/)
    assert.match(upload, /<option selected="">Round 1<\/option>/)
    assert.match(renderInWorkspace(h(UploadRoute), '/upload?journey=missing'), /找不到此招聘流程/)

  } finally {
    await vite.close()
  }
})
