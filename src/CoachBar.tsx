import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Icon } from './Icon'
import { scrollContainerToBottom } from './coachScroll'
import { getCoachMessages, readJourneyCoach, saveCoachMessages, saveJourneyCoachMessage } from './storage/db'
import type { CoachMessage as StoredCoachMessage, Interview, InterviewJourney } from './storage/types'
import { buildJourneyCoachContext, journeyCoachInterviews, journeyContextVersion } from './journeyCoachContext'

type CoachMessage = Omit<StoredCoachMessage, 'id' | 'interviewId' | 'questionKey' | 'createdAt'> & { contextVersion?: string }
const prompts = [
  '综合评价我目前的面试表现。',
  '我有哪些需要重点改善的问题？',
  '下一轮面试应该重点准备什么？',
]

type Props = { open: boolean; onOpenChange: (open: boolean) => void } & (
  { reference: string; interviewData: Interview; journey?: never; members?: never } |
  { journey: InterviewJourney; members: Interview[]; reference?: never; interviewData?: never }
)

function trimCoachHistory(messages: CoachMessage[]) {
  const maxChars = 8000
  const recentMessages = messages.filter((message) => !message.error && !message.incomplete && message.content.trim()).slice(-12)
  const selected: Array<{ role: 'user' | 'assistant'; content: string }> = []
  let remaining = maxChars

  for (const message of [...recentMessages].reverse()) {
    if (remaining <= 0) break
    const content = message.content.length > remaining
      ? message.content.slice(-remaining).replace(/^[\uDC00-\uDFFF]/, '')
      : message.content
    selected.push({ role: message.role, content })
    remaining -= content.length
  }

  return selected.reverse()
}

export function CoachBar({ reference = '', interviewData, journey, members, open, onOpenChange }: Props) {
  const [prompt, setPrompt] = useState('')
  const [messages, setMessages] = useState<CoachMessage[]>([])
  const [loading, setLoading] = useState(false)
  const [ready, setReady] = useState(false)
  const [notice, setNotice] = useState('')
  const [version, setVersion] = useState<string>()
  const [coverage, setCoverage] = useState<{ labels: string[]; eligible: number }>()
  const messagesContainerRef = useRef<HTMLDivElement>(null)
  const requestRef = useRef<AbortController | null>(null)
  const journeyId = journey?.id
  const interviewId = interviewData?.id
  const questionIndex = /^Question (\d+)$/.exec(reference)
  const savedQuestions = interviewData?.analysis?.qa_analysis
  const qaAnalysis = Array.isArray(savedQuestions) ? savedQuestions : []
  const detail = questionIndex ? qaAnalysis[Number(questionIndex[1]) - 1] : undefined
  const questionKey = questionIndex && detail && typeof detail === 'object'
    ? JSON.stringify([reference, 'question' in detail ? detail.question : '', 'answer' in detail ? detail.answer : ''])
    : undefined
  const journeyOpen = !!journeyId && open
  const blocked = !!journey && ready && coverage?.eligible === 0

  function describe(context: ReturnType<typeof buildJourneyCoachContext>) {
    return {
      eligible: context.eligibleCount,
      labels: context.interviews.map(item => `${item.round || '未填写轮次'} · ${item.date.slice(0, 10)}`),
    }
  }

  useEffect(() => () => requestRef.current?.abort(), [])

  useEffect(() => {
    let active = true
    async function restore() {
      if (journeyId && journeyOpen) {
        const snapshot = await readJourneyCoach(journeyId)
        const evidence = journeyCoachInterviews(journeyId, snapshot.interviews)
        const snapshotVersion = await journeyContextVersion(snapshot.journey, evidence)
        if (active && !requestRef.current) {
          setMessages(snapshot.messages)
          setVersion(snapshotVersion)
          setCoverage(describe(buildJourneyCoachContext(snapshot.journey, evidence, '')))
        }
      } else if (interviewId) {
        const stored = await getCoachMessages(interviewId, questionKey)
        if (active && !requestRef.current) setMessages(stored)
      }
      if (active && (journeyOpen || interviewId)) setReady(true)
    }
    void restore().catch(() => {
      if (active) setNotice('暂时无法读取对话记录，请刷新后重试。')
    })
    return () => { active = false }
  }, [interviewId, journeyId, journeyOpen, members, questionKey])

  useEffect(() => {
    if (open) scrollContainerToBottom(messagesContainerRef.current)
  }, [messages, open])

  async function send(input: string) {
    const question = input.trim()
    if (!question || !ready || blocked || requestRef.current) return
    const controller = new AbortController()
    requestRef.current = controller
    setNotice('')
    setLoading(true)
    const turnId = crypto.randomUUID()
    let streamedReply = ''
    let contextVersion: string | undefined
    let pending = false
    let save: ((message: CoachMessage, id: string) => Promise<void>) | undefined
    try {
      let body
      let endpoint = 'interviews'
      if (journeyId) {
        const snapshot = await readJourneyCoach(journeyId)
        const evidence = journeyCoachInterviews(journeyId, snapshot.interviews)
        contextVersion = await journeyContextVersion(snapshot.journey, evidence)
        setVersion(contextVersion)
        setMessages(snapshot.messages)
        const context = buildJourneyCoachContext(snapshot.journey, evidence, question)
        setCoverage(describe(context))
        if (!evidence.length) return
        if (!context.interviews.length) throw new Error('暂时无法在长度限制内纳入面试证据。')
        body = { question, context, history: trimCoachHistory(snapshot.messages.filter(item => item.contextVersion === contextVersion)) }
        endpoint = 'journeys'
        const savedVersion = contextVersion
        save = (message, id) => saveJourneyCoachMessage({ ...message, id, journeyId, contextVersion: savedVersion, createdAt: new Date().toISOString() })
      } else if (interviewData) {
        if (reference && !questionKey) throw new Error('暂时无法读取此题的问答。')
        body = {
          question, reference, history: trimCoachHistory(messages),
          transcript: detail || interviewData.analysis?.analysis_scope_limited || interviewData.analysis?.answer_source === 'semantic_v2' ? '' : interviewData.transcript,
          analysis: {
            ...(detail ? { reference_detail: detail } : { qa_analysis: qaAnalysis }),
            analysis_scope_limited: interviewData.analysis?.analysis_scope_limited,
            answer_source: interviewData.analysis?.answer_source,
          },
          role: interviewData.role, jd: interviewData.jd, round: interviewData.round,
        }
        save = (message, id) => saveCoachMessages([{ ...message, id, interviewId: interviewData.id, questionKey, createdAt: new Date().toISOString() }])
      }
      if (!save || controller.signal.aborted) return
      const user: CoachMessage = { role: 'user', content: question, contextVersion }
      await save(user, `${turnId}:0-user`)
      if (controller.signal.aborted) return
      setMessages(current => [...current, user, { role: 'assistant', content: '', contextVersion }])
      setPrompt('')
      pending = true
      const response = await fetch(`http://127.0.0.1:8000/api/${endpoint}/coach`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: controller.signal,
      })
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}))
        throw new Error(errorData.error || '教练暂时无法回答，请稍后重试。')
      }
      if (!response.body) throw new Error('浏览器无法读取流式响应，请重试。')
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let finished = false
      while (!finished) {
        const { value, done } = await reader.read()
        buffer += decoder.decode(value, { stream: !done })
        let delimiter = /\r?\n\r?\n/.exec(buffer)
        while (delimiter?.index !== undefined) {
          const rawEvent = buffer.slice(0, delimiter.index).replace(/\r/g, '')
          buffer = buffer.slice(delimiter.index + delimiter[0].length)
          const eventName = rawEvent.split('\n').find((line) => line.startsWith('event:'))?.slice(6).trim()
          const dataLine = rawEvent.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n')
          if (dataLine) {
            const payload = JSON.parse(dataLine)
            if (eventName === 'delta' && typeof payload.text === 'string') {
              streamedReply += payload.text
              setMessages((current) => current.map((item, index) => index === current.length - 1 ? { ...item, content: item.content + payload.text } : item))
            }
            if (eventName === 'error') throw new Error(payload.message || '生成回答时发生错误，请重试。')
            if (eventName === 'done') finished = true
          }
          delimiter = /\r?\n\r?\n/.exec(buffer)
        }
        if (done) break
      }
      if (!finished) throw new Error('连接中断，回答没有完整生成。请重新提问。')
      await save({ role: 'assistant', content: streamedReply }, `${turnId}:1-assistant`)
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : '回答失败，请重试。'
      if (!controller.signal.aborted) {
        if (pending) setMessages(current => [...current.slice(0, -1), { role: 'assistant', content: errorMessage, error: true, contextVersion }])
        else setNotice(errorMessage)
      }
      if (pending && save) await save({ role: 'assistant', content: streamedReply || errorMessage, error: true, incomplete: true }, `${turnId}:1-assistant`).catch(() => {})
    } finally {
      requestRef.current = null
      setLoading(false)
      // A change during generation still leaves the reply in its original version.
      if (journeyId && !controller.signal.aborted) {
        void readJourneyCoach(journeyId).then(async snapshot => {
          const evidence = journeyCoachInterviews(journeyId, snapshot.interviews)
          const current = await journeyContextVersion(snapshot.journey, evidence)
          if (!requestRef.current && !controller.signal.aborted) {
            setVersion(current)
            if (current !== contextVersion) setCoverage(describe(buildJourneyCoachContext(snapshot.journey, evidence, '')))
          }
        }).catch(() => {})
      }
    }
  }

  const labels = coverage?.labels ?? []
  return <>
    {!journey && !open && <button className="coach-launch" onClick={() => onOpenChange(true)}><Icon name="spark" size={17}/> Ask AI Coach</button>}
    {open && <><button className="coach-backdrop" aria-label="关闭 AI Coach" onClick={() => onOpenChange(false)}/><aside className="coach-panel" aria-label="AI Coach chat">
      <header className="coach-header"><div><Icon name="spark" size={17}/><strong>{journey ? 'Journey AI Coach' : 'AI Coach'}</strong></div><button className="coach-close" onClick={() => onOpenChange(false)} aria-label="收起 AI Coach">收起</button></header>
      <div className="coach-session-context">{journey ? <><strong>{journey.name}</strong><span>当前招聘流程 · {coverage ? `纳入 ${labels.length} 场${labels.length !== coverage.eligible ? ` / 有效 ${coverage.eligible} 场` : ''}` : '读取面试证据中…'}</span>
        {labels.length > 0 && <span className="coach-rounds">{labels.join(' / ')}</span>}</>
        : reference ? `围绕 ${reference} 交流` : '基于整场面试分析交流'}</div>
      <div ref={messagesContainerRef} className="coach-messages" aria-live="polite">
        {notice && <div className="coach-empty" role="status">{notice}</div>}
        {blocked && <div className="coach-empty">此流程暂无可用面试。完成至少一场含可靠问答的面试复盘后，即可开始提问。</div>}
        {!journey && messages.length === 0 && <div className="coach-empty">你可以询问回答中的亮点、改进方式，或怎样更清楚地组织表达。</div>}
        {messages.map((message, index) => <div key={index} className={`chat-row ${message.role} ${message.error ? 'chat-error' : ''}`}>
          <div className="chat-bubble reading-prose">{journey && version && message.contextVersion !== version && <span className="coach-history-tag">基于历史上下文</span>}{message.role === 'assistant' ? <><ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>{loading && index === messages.length - 1 && <span className="typing-cursor"/>}{message.error && <button className="retry-message" onClick={() => setPrompt(messages[index - 1]?.content || '')}>重试此问题</button>}</> : message.content}</div>
        </div>)}
      </div>
      <form className="coach-composer" onSubmit={event => { event.preventDefault(); void send(prompt) }}>
        {journey && !blocked && <div className="coach-shortcuts">{prompts.map(text =>
          <button key={text} type="button" disabled={!ready || loading} onClick={() => void send(text)}>{text}</button>)}</div>}
        <textarea aria-label="向 AI Coach 提问" rows={3} maxLength={4000} disabled={blocked} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={journey ? "问问这个招聘流程的表现或准备方向…" : "Ask anything about your interview..."} />
        <div className="composer-footer"><small>点击发送按钮发送 · Enter 换行</small><button aria-label="发送消息" type="submit" disabled={!ready || blocked || !prompt.trim() || loading}>{loading ? <span className="spinner"/> : <Icon name="chevron" size={17}/>}</button></div>
      </form>
    </aside></>}
  </>
}

