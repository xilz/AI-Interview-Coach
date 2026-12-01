import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { validRefinement, refinementText, normalizeRefinementMarkdown, type RefinementTab } from './refinement'
import { useEffect, useRef, useState } from 'react'
import { getInterview, saveReconstruction } from './storage/db'
import type { Interview, ReconstructionResult } from './storage/types'

export function AnswerReconstruction({ interview, question, answer, index }: { interview: Interview; question: string; answer: string; index: number }) {
  const questionId = JSON.stringify([index, question, answer])
  const initial = interview.reconstructions?.[questionId]
  const [result, setResult] = useState<ReconstructionResult | undefined>(validRefinement(initial, questionId) ? initial : undefined)
  const [tab, setTab] = useState<RefinementTab>('structuredAnswer')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])
  async function generate() {
    if (lock.current) return
    setError(''); setCopied(false)
    if (result) return
    lock.current = true; setBusy(true)
    try {
      const stored = (await getInterview(interview.id))?.reconstructions?.[questionId]
      let generated = validRefinement(stored, questionId) ? stored : undefined
      if (!generated) {
        const response = await fetch('http://127.0.0.1:8000/api/interviews/reconstruct', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId, question, answer, answer_source: interview.analysis?.answer_source, role: interview.role || '', round: interview.round?.slice(0, 200), jd: (interview.jd || '').slice(0, 10000) }) })
        if (!response.ok) throw new Error('回答优化失败，请稍后重试。')
        generated = await response.json()
        if (!validRefinement(generated, questionId)) throw new Error('返回格式异常，请重试。')
        await saveReconstruction(interview.id, generated)
      }
      setResult(generated)
    } catch (e) { setError(e instanceof Error ? e.message : '整理失败，请重试。') }
    finally { lock.current = false; setBusy(false) }
  }
  return <section className="answer-reconstruction" aria-label="Optimize Your Answer">
    {!result && <button className="refinement-trigger" disabled={busy} onClick={() => void generate()}><span className="refinement-dot" aria-hidden="true"/> {busy ? '正在优化回答…' : 'Optimize Your Answer'}</button>}
    {result && <h3 className="refinement-title"><span className="refinement-dot" aria-hidden="true"/> Optimize Your Answer</h3>}
    {!result ? <>
      {busy && <span role="status" className="refinement-status">正在整理结构和表达</span>}
      {error && <p role="alert">{error} 请点击上方入口重试。</p>}
    </> : <>
      <div className="refinement-tabs" role="tablist" aria-label="回答优化内容">
        {(['structuredAnswer', 'conciseAnswer', 'revisionReasons'] as const).map((value, i) => <button key={value} id={`${index}-tab-${value}`} role="tab" aria-selected={tab === value} aria-controls={`${index}-refinement-panel`} onClick={() => { setTab(value); setCopied(false); setError('') }}>{['结构化整理', '面试精简版', '修改依据'][i]}</button>)}
      </div>
      <div id={`${index}-refinement-panel`} role="tabpanel" aria-labelledby={`${index}-tab-${tab}`} className="refinement-content reading-prose">
        {tab === 'revisionReasons' ? <ol>{result.revisionReasons.map((reason, i) => <li key={i}>{reason}</li>)}</ol> : <ReactMarkdown remarkPlugins={[remarkGfm]}>{normalizeRefinementMarkdown(result[tab])}</ReactMarkdown>}
      </div>
      <footer><button className="primary-button refinement-copy" onClick={() => { void navigator.clipboard.writeText(refinementText(result, tab)).then(() => setCopied(true)).catch(() => setError('复制失败，请手动选择文本复制。')) }}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h4"/></svg>{copied ? '已复制' : '复制当前内容'}</button><span role="status">{copied ? '内容已复制' : ''}</span></footer>
      {error && <p role="alert">{error}</p>}
    </>}
  </section>
}
