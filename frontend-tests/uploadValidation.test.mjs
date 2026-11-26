import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { normalizeUploadRole, uploadRoleError } from '../src/uploadValidation.ts'
import { roleGroups, filterRoleInterviews } from '../src/folderWorkspaceModel.ts'
import { readRecoveredStorage } from '../src/storageRefresh.ts'
test('required role rejects blank and whitespace, preserves valid trimmed spelling',()=>{
 for(const role of ['', '   ', '\n\t']) assert.ok(uploadRoleError(role))
 assert.equal(uploadRoleError(' Frontend Engineer '),'')
 assert.equal(normalizeUploadRole(' Frontend Engineer '),'Frontend Engineer')
 const rows=[{id:'a',createdAt:'1',updatedAt:'1',role:normalizeUploadRole(' Frontend Engineer ')},{id:'b',createdAt:'2',updatedAt:'2',role:'frontend engineer'},{id:'old',createdAt:'0',updatedAt:'0'}]
 assert.equal(roleGroups(rows)[0].count,2)
 assert.equal(filterRoleInterviews(rows,'')[0].id,'old')
})
test('only successful recovery clears stale notices; newer notices survive',async()=>{
 let version=1
 assert.equal((await readRecoveredStorage(async()=>[],()=>version)).clearNotice,true)
 await assert.rejects(readRecoveredStorage(async()=>{throw Error('blocked')},()=>version),/blocked/)
 const result=await readRecoveredStorage(async()=>{version++;return []},()=>version)
 assert.equal(result.clearNotice,false)
})
test('upload wires shared validation and trimmed persistence; identity placeholders removed',async()=>{
 const source=await readFile(new URL('../src/App.tsx',import.meta.url),'utf8')
 assert.match(source,/role: normalizeUploadRole\(role\)/)
 assert.match(source,/disabled=\{!file \|\| !!uploadRoleError\(role\)/)
 assert.doesNotMatch(source,/My Profile|Jordan Davis|sidebar-foot|FolderPicker/)
 assert.match(source,/请填写实际岗位名称/)
})
