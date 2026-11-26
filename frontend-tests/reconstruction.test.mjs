import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { createInterview, getInterview, saveReconstruction, closeInterviewDatabaseForTests } from '../src/storage/db.ts'
import { validRefinement, refinementText, normalizeRefinementMarkdown } from '../src/refinement.ts'
const result = { questionId: 'q1', structuredAnswer: '概括\n\n第一，`this`。', conciseAnswer: '简短的完整回答。', revisionReasons: ['建立框架', '删除重复', '补充知识'] }
test('three tabs select actual copy text and reject old data', () => {
  assert.equal(validRefinement({ structure: { reconstructedAnswer: 'old' } }, 'q1'), false)
  assert.equal(validRefinement(null, 'q1'), false)
  assert.equal(validRefinement(result, 'q2'), false)
  assert.equal(validRefinement(result, 'q1'), true)
  assert.equal(refinementText(result, 'structuredAnswer'), result.structuredAnswer)
  assert.equal(refinementText(result, 'conciseAnswer'), result.conciseAnswer)
  assert.equal(refinementText(result, 'revisionReasons'), '1. 建立框架\n2. 删除重复\n3. 补充知识')
})
test('saved results reload independently; legacy data and source remain safe', async () => {
  await createInterview({ id: 'test', role: '', round: '', company: '', transcript: 'original', analysis: { overall_summary: 'feedback' }, reconstructions: { old: { structure: { reconstructedAnswer: 'legacy' } } }, status: 'analyzed', createdAt: '', updatedAt: '' })
  await Promise.all([saveReconstruction('test', result), saveReconstruction('test', { ...result, questionId: 'q2', conciseAnswer: 'other' })])
  const record = await getInterview('test')
  assert.equal(validRefinement(record.reconstructions.q1, 'q1'), true)
  assert.equal(record.reconstructions.q2.conciseAnswer, 'other')
  assert.equal(record.reconstructions.old.structure.reconstructedAnswer, 'legacy')
  assert.equal(record.transcript, 'original')
  assert.equal(record.analysis.overall_summary, 'feedback')
  await closeInterviewDatabaseForTests()
})

test('refinement renders Markdown paragraphs, emphasis, code, and a copy button', async () => {
  const { readFile } = await import('node:fs/promises')
  const ts = await import('typescript')
  const React = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  let source = await readFile(new URL('../src/AnswerReconstruction.tsx', import.meta.url), 'utf8')
  source = source.replace("import { getInterview, saveReconstruction } from './storage/db'", 'const getInterview = async () => undefined; const saveReconstruction = async () => {};')
  source = source.replace("from './refinement'", `from '${new URL('../src/refinement.ts', import.meta.url).href}'`)
  for (const name of ['react-markdown', 'remark-gfm', 'react']) source = source.replace(`from '${name}'`, `from '${import.meta.resolve(name)}'`)
  let code = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
  code = code.replace('"react/jsx-runtime"', JSON.stringify(import.meta.resolve('react/jsx-runtime')))
  const { AnswerReconstruction } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
  const questionId = JSON.stringify([0, 'question', 'answer'])
  const html = renderToStaticMarkup(React.createElement(AnswerReconstruction, { interview: { id: 'one', reconstructions: { [questionId]: { ...result, questionId, structuredAnswer: '简短概括。\\n\\n**第一，绑定不同。**\\n\\n解释 `this`。' } } }, index: 0, question: 'question', answer: 'answer', feedback: '' }))
  assert.match(html, /<p>简短概括。<\/p>/)
  assert.match(html, /<strong>第一，绑定不同。<\/strong>/)
  assert.match(html, /<code>this<\/code>/)
  assert.match(html, /class="primary-button refinement-copy"/)
  assert.match(html, /<svg/)
  assert.match(html, /复制当前内容/)
  assert.match(html, /Optimize Your Answer<\/h3>/)
  assert.doesNotMatch(html, /<details|<summary/)
  const initialHtml = renderToStaticMarkup(React.createElement(AnswerReconstruction, { interview: { id: 'one' }, index: 0, question: 'question', answer: 'answer', feedback: '' }))
  assert.match(initialHtml, /class="refinement-trigger"/)
  assert.match(initialHtml, /Optimize Your Answer<\/button>/)
  assert.doesNotMatch(initialHtml, /<details|<summary|帮我优化回答/)

})

test('QuestionCard owns exactly one refinement below Dimensions', async () => {
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const card = source.slice(source.indexOf('function QuestionCard('), source.indexOf('type CoachMessage ='))
  assert.equal((source.match(/<AnswerReconstruction /g) || []).length, 1)
  assert.ok(card.indexOf('<AnswerReconstruction ') > card.indexOf('</details>'))
  assert.ok(card.indexOf('<AnswerReconstruction ') < card.lastIndexOf('</div>'))
})

 test('literal newline escapes become paragraphs without changing code', () => {
  assert.equal(normalizeRefinementMarkdown('开头\\n\\n**观点**'), '开头\n\n**观点**')
  const code = '`value\\n`\n\n```js\nconst x = "\\n"\n```'
  assert.equal(normalizeRefinementMarkdown(code), code)
  assert.equal(refinementText({ ...result, structuredAnswer: '开头\\n\\n解释' }, 'structuredAnswer'), '开头\n\n解释')
 })
