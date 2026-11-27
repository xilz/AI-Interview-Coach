import { Icon } from './Icon'
import { beginAnalysisActivity } from './analysisActivity'
import { AnswerReconstruction } from './AnswerReconstruction'
import { normalizeUploadRole, uploadRoleError } from './uploadValidation'
import { FolderWorkspace, FolderNavigation, InterviewHistory, StorageBanner } from './folderWorkspace'
import { useState, type KeyboardEvent, type ReactNode, useEffect, useRef } from 'react'
import { Link, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { combineIssueAndEvidence, getNextTimeContent, getOverallAssessment, getSummaryPoints, hasAssessableAnswer, isAssessmentLevel, removeRepeatedFeedback } from './reviewFormatting'
import { scrollContainerToBottom } from './coachScroll'
import { getInterview, getCoachMessages, saveCoachMessages, updateInterview } from './storage/db'
import { migrateLegacyInterview } from './storage/migrate'
import { loadInterviewReview, shouldSkipAnalysis } from './storage/recovery'
import { fetchWithTimeout } from './request'
import { analysisRequestKey, normalizeAnalysisContext } from './analysisRequestKey'
import { persistTranscribedInterview } from './storage/upload'
import { InterviewPersistenceError, persistAnalysis } from './storage/analysis'
import { JourneyForm, JourneyOverview } from './InterviewJourney'
import { interviewRounds, journeyLink, journeyUploadDefaults } from './journeyModel'
import { useWorkspace } from './workspaceContext'
import type { CoachMessage as StoredCoachMessage, Interview, InterviewAnalysis, InterviewJourney } from './storage/types'
import './App.css'

function Shell({ children }: { children: ReactNode }) {
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const { interviews, error: historyError } = useWorkspace()
  const navigate = useNavigate()
  return <div className="app-shell">
    {sidebarOpen && <><button className="sidebar-scrim" aria-label="Close menu" onClick={() => setSidebarOpen(false)} /><aside className="sidebar">
      <button className="new-interview" onClick={() => navigate('/upload')}><Icon name="plus" /> <span>Start New</span><span className="shortcut">⌘ K</span></button>
      <div className="side-label">岗位方向</div>
      <FolderNavigation />
      <div className="history-heading"><span className="side-label">RECENT</span><Link className="side-label" to="/history">SEE ALL</Link></div>
      <div className="history-list">{historyError ? <p>{historyError}</p> : interviews.map((item) => <button className="history-item" key={item.id} onClick={() => navigate(`/interview/${encodeURIComponent(item.id)}`)}>
        <span className="history-role">{item.role}</span><span className="history-meta">{item.round} · {item.company}</span><span className="history-date">{new Date(item.updatedAt).toLocaleDateString()}</span>
      </button>)}</div>
    </aside></>}
    <header className="topbar"><div className="topbar-left"><button className="icon-button menu-button" onClick={() => setSidebarOpen(!sidebarOpen)} aria-label={sidebarOpen ? 'Close sidebar' : 'Open sidebar'}><Icon name="menu" size={20}/></button><Link to="/" className="brand"><span className="brand-mark"><Icon name="spark" size={17}/></span><span>interview<span className="brand-light">coach</span></span></Link></div></header>
    <main className="main-area"><StorageBanner />{children}</main>
  </div>
}

function Home() {
  const navigate = useNavigate()
  return <div className="home-view"><div className="home-center"><div className="home-icon"><Icon name="upload" size={23}/></div><h1>Your interview workspace</h1><p>Upload a recording to get thoughtful, actionable coaching.</p><button className="primary-button" onClick={() => navigate('/upload')}><Icon name="plus" size={17}/> Upload Interview</button><span className="home-hint">Audio or video recording · MP3, WAV, MP4</span></div><div className="home-footer"><span><span className="status-dot"/> Your recordings stay yours</span><span>Private workspace</span></div></div>
}

export function UploadRoute() {
  const { search } = useLocation()
  const { journeys, loading, error } = useWorkspace()
  const params = new URLSearchParams(search)
  const journeyId = params.get('journey')
  const initialRole = params.get('role') ?? ''
  const journey = journeys.find(item => item.id === journeyId)
  if (journeyId !== null && !journey) {
    return <div className="form-page">
      <p role="status">{error || (loading ? '正在读取招聘流程…' : '找不到此招聘流程，请重新选择。')}</p>
      <Link to="/upload">返回上传</Link>
    </div>
  }
  return <Upload key={search} initialJourney={journey} initialRole={initialRole} />
}

function Upload({ initialJourney, initialRole }: { initialJourney?: InterviewJourney; initialRole: string }) {
  const navigate = useNavigate()
  const { interviews, journeys, refresh } = useWorkspace()
  const [selection, setSelection] = useState(initialJourney)
  const [creatingJourney, setCreatingJourney] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [role, setRole] = useState(initialJourney?.role ?? initialRole)
  const [round, setRound] = useState(() => initialJourney ? journeyUploadDefaults(initialJourney, interviews).round : '')
  const [company, setCompany] = useState(initialJourney?.company ?? '')
  const [jd, setJd] = useState(initialJourney?.defaultJd ?? '')
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  const uploadLock = useRef(false)
  const buffered = useRef<{ file: File; id: string; filename?: string; transcript: string } | null>(null)

  function chooseJourney(journey?: InterviewJourney) {
    setSelection(journey)
    if (journey) {
      const defaults = journeyUploadDefaults(journey, interviews)
      setRole(defaults.role)
      setRound(defaults.round)
      setCompany(defaults.company)
      setJd(defaults.jd)
    }
    setError('')
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    const roleError = uploadRoleError(role)
    if (roleError) { setError(roleError); return }
    if (!file || !round || uploadLock.current || creatingJourney) return

    uploadLock.current = true
    setUploading(true)
    setError('')

    let stage = 'Upload'
    try {
      let draft = buffered.current
      if (draft?.file !== file) {
        buffered.current = null
        const formData = new FormData()
        formData.append('file', file)
        const response = await fetchWithTimeout('http://127.0.0.1:8000/api/interviews/upload', {
          method: 'POST',
          body: formData,
        }, 15 * 60 * 1000, 'Upload and transcription')
        const data = await response.json().catch(() => null)
        if (!response.ok) {
          if (data?.stage === 'audio_processing') stage = 'Audio Processing'
          if (data?.stage === 'transcription') stage = 'Transcription'
          throw new Error(typeof data?.error === 'string' ? data.error : `HTTP ${response.status}`)
        }
        stage = 'Transcription'
        if (typeof data?.transcript !== 'string' || !data.transcript.trim()) {
          throw new Error('No usable speech was transcribed. Check that the recording contains clear speech, then upload it again.')
        }
        draft = {
          file, id: crypto.randomUUID(), transcript: data.transcript,
          filename: typeof data.filename === 'string' ? data.filename : file.name,
        }
        buffered.current = draft
      }

      stage = 'Transcript Persistence'
      const now = new Date().toISOString()
      await persistTranscribedInterview({
        id: draft.id, filename: draft.filename, transcript: draft.transcript,
        role: normalizeUploadRole(role), round, company, jd, journeyId: selection?.id,
        status: 'transcribed', createdAt: now, updatedAt: now,
      })
      buffered.current = null
      navigate(`/processing?interview=${encodeURIComponent(draft.id)}`)
    } catch (err) {
      console.error(`${stage} failed`, err instanceof Error ? err.name : 'UnknownError')
      setError(`${stage} failed: ${err instanceof Error ? err.message : 'Please try again.'}`)
    } finally {
      uploadLock.current = false
      setUploading(false)
    }
  }

  return (
    <div className="form-page">
      <div className="breadcrumbs">
        <Link to="/">Workspace</Link>
        <Icon name="chevron" size={14} />
        <span>New interview</span>
      </div>

      <div className="form-heading">
        <div className="eyebrow">INTERVIEW REVIEW</div>
        <h1>Upload an interview</h1>
        <p>Add a recording and a little context to get started.</p>
      </div>

      <div className="journey-upload-options">
        <div className="journey-actions">
          <label htmlFor="upload-journey">招聘流程</label>
          <select id="upload-journey" value={selection?.id ?? ''} disabled={uploading || creatingJourney}
            onChange={event => chooseJourney(journeys.find(journey => journey.id === event.target.value))}>
            <option value="">独立面试</option>
            {selection && !journeys.some(journey => journey.id === selection.id) && <option value={selection.id}>{selection.name}</option>}
            {journeys.map(journey => <option key={journey.id} value={journey.id}>{journey.role} · {journey.name}{journey.company && ` · ${journey.company}`}</option>)}
          </select>
          <button type="button" className="secondary-button" disabled={uploading || creatingJourney} aria-label="新建招聘流程" onClick={() => setCreatingJourney(true)}>新建</button>
        </div>
        {creatingJourney && <>
          <JourneyForm initial={{ role, company, defaultJd: jd }} onSaved={async journey => {
            chooseJourney(journey)
            await refresh()
            setCreatingJourney(false)
          }} onCancel={() => setCreatingJourney(false)} />
        </>}
      </div>

      <form className="upload-form" onSubmit={handleSubmit}>
        <fieldset className="upload-fields" disabled={uploading || creatingJourney}>
        <div className="field-block">
          <label>
            Interview recording <span className="required">Required</span>
          </label>

          <label className={`dropzone ${file ? 'has-file' : ''}`}>
            <input
              type="file"
              accept="audio/*,video/*"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />

            {file ? (
              <>
                <span className="file-icon">
                  <Icon name="upload" />
                </span>

                <span className="file-info">
                  <strong>{file.name}</strong>
                  <small>
                    {(file.size / (1024 * 1024)).toFixed(1)} MB · Ready to analyze
                  </small>
                </span>

                <span className="change-file">Change</span>
              </>
            ) : (
              <>
                <span className="upload-icon">
                  <Icon name="upload" size={20} />
                </span>

                <span>
                  <strong>Choose a file or drag it here</strong>
                  <small>MP3, WAV, M4A, MP4 · Up to 500 MB</small>
                </span>
              </>
            )}
          </label>
        </div>

        <div className="field-row">
          <div className="field-block">
            <label htmlFor="position">
              Position <span className="required">Required</span>
            </label>

            <select
              id="position"
              value={role}
              aria-describedby="role-help"
              onBlur={() => { if (uploadRoleError(role)) setError(uploadRoleError(role)) }}
              onChange={(e) => setRole(e.target.value)}
              required
              disabled={!!selection}
            >
              <option value="" disabled>
                Select a position
              </option>
              <option>AI Product Manager</option>
              <option>Software Engineer</option>
              <option>Data Analyst</option>
              <option>Other</option>
              {role && !['AI Product Manager', 'Software Engineer', 'Data Analyst', 'Other'].includes(role) && <option>{role}</option>}
            </select>
          </div>

          <div className="field-block">
            <label htmlFor="round">
              Interview round <span className="required">Required</span>
            </label>

            <select
              id="round"
              value={round}
              onChange={(e) => setRound(e.target.value)}
              required
            >
              <option value="" disabled>
                Select a round
              </option>

              {interviewRounds.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </div>
        </div>

        <p id="role-help" className="home-hint">Target Role 为必填项，请填写实际岗位名称，不能只输入空格。</p>
        <div className="field-block">
          <label htmlFor="company">
            Company <span className="optional">Optional</span>
          </label>

          <input
            id="company"
            value={company}
            onChange={(e) => setCompany(e.target.value)}
            placeholder="e.g. Acme"
          />
        </div>

        <div className="field-block">
          <label htmlFor="jd">
            Job description <span className="optional">Optional</span>
          </label>

          <textarea
            id="jd"
            rows={4}
            value={jd}
            onChange={(e) => setJd(e.target.value)}
            placeholder="Paste the job description to give your interview review more context."
          />

          <small className="field-help">
            Used as context for your interview review.
          </small>
        </div>

        {error && (
          <div className="error-message">
            {error}
          </div>
        )}

        <div className="form-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={() => navigate(selection ? journeyLink(selection.id) : '/')}
            disabled={uploading}
          >
            Cancel
          </button>

          <button
            className="primary-button"
            type="submit"
            disabled={!file || !!uploadRoleError(role) || !round || uploading || creatingJourney}
          >
            {uploading ? 'Uploading...' : 'Start analysis'}
            {!uploading && <Icon name="chevron" size={16} />}
          </button>
        </div>
        </fieldset>
      </form>
    </div>
  )
}

type AnalysisRequest = {
  controller: AbortController
  promise: Promise<InterviewAnalysis>
  subscribers: number
  cancelTimer?: ReturnType<typeof setTimeout>
}

const analysisRequestsInFlight = new Map<string, AnalysisRequest>()

function subscribeToAnalysis(interview: Pick<Interview, 'transcript' | 'jd' | 'role' | 'round'>) {
  const context = normalizeAnalysisContext(interview)
  const requestKey = analysisRequestKey(interview)
  let entry = analysisRequestsInFlight.get(requestKey)
  if (entry?.cancelTimer) {
    clearTimeout(entry.cancelTimer)
    entry.cancelTimer = undefined
  }
  if (!entry) {
    const controller = new AbortController()
    const promise = fetchWithTimeout('http://127.0.0.1:8000/api/interviews/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(context),
      signal: controller.signal,
    }, 10 * 60 * 1000, 'Interview analysis').then(async (response) => {
      const data = await response.json()
      if (!response.ok) throw new Error(data?.error || 'Interview analysis failed')
      return data
    })
    entry = { controller, promise, subscribers: 0 }
    analysisRequestsInFlight.set(requestKey, entry)
    const clearRequest = () => {
      if (analysisRequestsInFlight.get(requestKey) === entry) {
        analysisRequestsInFlight.delete(requestKey)
      }
    }
    promise.then(clearRequest, clearRequest)
  }

  entry.subscribers += 1
  let released = false
  return {
    promise: entry.promise,
    release: () => {
      if (released) return
      released = true
      entry!.subscribers -= 1
      if (entry!.subscribers === 0) {
        // Defer abort by one task so StrictMode's immediate effect replay can
        // resubscribe to the same request instead of issuing a second one.
        entry!.cancelTimer = setTimeout(() => {
          if (entry!.subscribers === 0 && analysisRequestsInFlight.get(requestKey) === entry) {
            entry!.controller.abort()
            analysisRequestsInFlight.delete(requestKey)
          }
        }, 0)
      }
    },
  }
}

async function loadLegacyProcessingInterview() {
  const migrated = await migrateLegacyInterview()
  if (migrated) return migrated
  const data = sessionStorage.getItem('interviewData')
  const id: unknown = data ? JSON.parse(data)?.id : undefined
  return loadInterviewReview(typeof id === 'string' ? id : undefined)
}

function ProcessingRoute() {
  const { search } = useLocation()
  return <Processing key={search} search={search} />
}

function Processing({ search }: { search: string }) {
  const navigate = useNavigate()
  const params = new URLSearchParams(search)
  const reanalyzeId = params.get('reanalyze')
  const persistedId = reanalyzeId ?? params.get('interview')

  const [error, setError] = useState('')
  const [progressState, setProgressState] = useState<'analyzing' | 'preparing' | 'failed'>('analyzing')
  const [retryAttempt, setRetryAttempt] = useState(0)
  const [persistencePending, setPersistencePending] = useState(false)
  const completedAnalysis = useRef<InterviewAnalysis | null>(null)

  useEffect(() => {
    let cancelled = false
    let releaseAnalysis: (() => void) | undefined
    let activeInterviewId: string | undefined
    const runAnalysis = async () => {
      try {
        setError('')
        setProgressState('analyzing')
        const record = persistedId ? await loadInterviewReview(persistedId) : await loadLegacyProcessingInterview()
        if (cancelled) return
        activeInterviewId = record.id
        if (!record.transcript.trim()) throw new Error('Transcript not found')

        if (!reanalyzeId && shouldSkipAnalysis(record)) {
          navigate(`/interview/${encodeURIComponent(record.id)}`, { replace: true })
          return
        }

        let analysisData = completedAnalysis.current

        // The transcript already exists in IndexedDB. Only analysis can be retried here.
        if (!reanalyzeId && !analysisData) {
          await updateInterview({ ...record, status: 'analyzing', error: undefined, updatedAt: new Date().toISOString() })
        }
        if (cancelled) return
        if (!analysisData) {
          const analysisRequest = subscribeToAnalysis(record)
          const endActivity = beginAnalysisActivity(record.id)
          const release = () => { endActivity(); analysisRequest.release() }
          releaseAnalysis = release
          try {
            analysisData = await analysisRequest.promise
            completedAnalysis.current = analysisData
          } finally {
            release()
            releaseAnalysis = undefined
          }
        }
        if (cancelled) return

        setProgressState('preparing')

        try {
          await persistAnalysis(record, analysisData)
          setPersistencePending(false)
        } catch (storageError) {
          setPersistencePending(true)
          if (storageError instanceof InterviewPersistenceError) throw storageError
          throw new InterviewPersistenceError(storageError)
        }

        requestAnimationFrame(() => {
          if (!cancelled) navigate(`/interview/${encodeURIComponent(record.id)}`, { replace: true })
        })
      } catch (err) {
        if (cancelled) return
        try {
          const record = activeInterviewId && !reanalyzeId && !completedAnalysis.current ? await getInterview(activeInterviewId) : undefined
          if (record) await updateInterview({ ...record, status: 'analysis_failed', error: err instanceof Error ? err.message : 'Analysis failed', updatedAt: new Date().toISOString() })
        } catch (storageError) { console.error('Interview persistence unavailable:', storageError) }
        setProgressState('failed')
        const stage = completedAnalysis.current ? 'Review Persistence'
          : err instanceof Error && err.message.startsWith('speaker_qa_extraction') ? 'Q&A Extraction' : 'Analysis'
        console.error(`${stage} failed`, err instanceof Error ? err.name : 'UnknownError')

        if (err instanceof Error) {
          setError(err.message)
        } else {
          setError('Failed to analyze the interview')
        }
      }
    }

    runAnalysis()
    return () => {
      // Ignore stale completions when React replays the effect or the user leaves.
      // The module-level in-flight request is shared so StrictMode's replay reuses it.
      cancelled = true
      releaseAnalysis?.()
    }
  }, [navigate, reanalyzeId, persistedId, retryAttempt])

  const steps = [
    'Processing audio',
    'Generating transcript',
    'Identifying questions and answers',
    'Analyzing interview responses',
    'Preparing interview review',
  ]

  return (
    <div className="processing-view">
      <div className="processing-icon">
        <Icon name="spark" size={24} />
      </div>

      <h1>Preparing your interview review</h1>

      <p>
        This usually takes a few minutes. You can stay here while we work.
      </p>

      <div className="processing-steps">
        {steps.map((step, index) => {
          // Upload and ASR have completed before this route is entered. The analyze
          // endpoint performs extraction and evaluation in one request, so both
          // backend phases remain active together until that request resolves.
          const isCompleted = index < 2 || (progressState === 'preparing' && index < 4)
          const isActive = progressState === 'analyzing' ? index === 2 || index === 3
            : progressState === 'preparing' && index === 4

          return (
            <div key={step} className={`processing-step ${isActive ? 'active' : ''} ${isCompleted ? 'completed' : ''}`}>
              <span className="step-indicator">
                {isActive ? <span className="spinner" /> : isCompleted ? '✓' : index + 1}
              </span>
              <span>{step}</span>
              {isActive && <small>In progress</small>}
            </div>
          )
        })}
      </div>

      {error && (
        <div className="processing-error" role="alert">
          {error}{' '}
          <p>Retry analysis uses the saved transcript only. To retry upload or transcription, return to the upload page and submit the recording again.</p>
          <button type="button" onClick={() => setRetryAttempt((attempt) => attempt + 1)}>
            {persistencePending ? 'Retry saving result' : 'Retry analysis'}
          </button>
        </div>
      )}
    </div>
  )
}

function Overview() {
  const { id: routeId } = useParams()
  const [coachReference, setCoachReference] = useState('')
  const [coachOpen, setCoachOpen] = useState(false)
  const [interviewData, setInterviewData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        await migrateLegacyInterview()
        const record = await loadInterviewReview(routeId)
        if (active) setInterviewData(record)
      } catch (error) {
        if (active) setLoadError(error instanceof Error ? error.message : 'Could not load this interview.')
      } finally {
        if (active) setLoading(false)
      }
    })()
    return () => { active = false }
  }, [routeId])

  if (loading) {
    return (
      <div className="overview-view">
        <p>Loading interview review...</p>
      </div>
    )
  }

  if (loadError || !interviewData) return <div className="overview-view"><p>{loadError || 'This interview could not be loaded.'}</p><Link to="/">Return to History</Link></div>

  const { role, round, company, analysis } = interviewData

  const qaAnalysis = Array.isArray(analysis?.qa_analysis) ? analysis.qa_analysis : []
  const overallAssessment = getOverallAssessment(analysis?.overall_assessment, qaAnalysis)
  const fallbackSummary = overallAssessment === 'Not Assessed'
    ? 'No candidate answer could be reliably attributed and assessed.'
    : overallAssessment === 'Excellent'
      ? 'The overall rating is Excellent. Review the question-level feedback below for the supporting details.'
      : overallAssessment === 'Needs Improvement'
        ? 'The overall rating is Needs Improvement. Review the question-level feedback below for the areas to work on.'
        : 'The overall rating is Good. Review the question-level feedback below for the supporting details.'
  const overallSummary = typeof analysis?.overall_summary === 'string' && analysis.overall_summary.trim()
    ? analysis.overall_summary.trim()
    : fallbackSummary
  const overallSummaryPoints = overallAssessment === 'Not Assessed'
    ? getSummaryPoints(undefined, fallbackSummary)
    : getSummaryPoints(analysis?.overall_summary_points, overallSummary)

  return (
    <div className={`review-layout ${coachOpen ? 'coach-is-open' : ''}`}>
    <div className="overview-view">
      <div className="breadcrumbs">
        <Link to="/">Workspace</Link>
        <Icon name="chevron" size={14} />
        <span>Interview review</span>
      </div>

      <div className="overview-header">
        <div>
          <div className="eyebrow">INTERVIEW REVIEW</div>

          <h1>{role || 'Interview'}</h1>

          <p>
            {round || 'Interview'}
            {company && (
              <>
                <span> · </span>
                {company}
              </>
            )}
          </p>
        </div>

        <div className="overview-date">
          {new Date().toLocaleDateString('en-US', {
            month: 'short',
            day: '2-digit',
            year: 'numeric',
          })}
        </div>
      </div>

      <section className="assessment">
        <div className="assessment-label">
          <span className="assessment-dot" />
          OVERALL ASSESSMENT
          <span className="qualitative">
            {overallAssessment}
          </span>
        </div>

        {overallAssessment === 'Not Assessed' && interviewData.transcript?.trim() && (
          <Link to={`/processing?reanalyze=${encodeURIComponent(interviewData.id)}`}>Retry analysis from saved transcript</Link>
        )}
        {overallSummaryPoints.length > 0 && (
          <ul className="overview-summary-points">
            {overallSummaryPoints.map((point, index) => (
              <li key={`${point.title}-${index}`}>
                {point.title && <strong>{point.title}</strong>}
                {point.title && ' '}
                {point.detail}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="questions-section">
        <div className="section-heading">
          <div>
            <div className="eyebrow">YOUR CONVERSATION</div>
            <h2>Interview Questions</h2>
          </div>

          <span className="question-count">
            {qaAnalysis.length} questions
          </span>
        </div>

        <div className="question-list">
          {qaAnalysis.map((item: any, index: number) => (
            <QuestionCard
              key={`${interviewData.id}:${index}`}
              interview={interviewData}
              index={index}
              number={`Q${index + 1}`}
              question={item.question}
              label={item.role_status === 'uncertain' ? 'Role uncertain' : !hasAssessableAnswer(item) ? 'Not Assessed' : isAssessmentLevel(item.overall_assessment) ? item.overall_assessment : 'Good'}
              detail={item}
              onToggle={(expanded) =>
                {
                  setCoachReference(expanded ? `Question ${index + 1}` : '')
                  if (expanded) setCoachOpen(true)
                }
              }
            />
          ))}
        </div>
      </section>

    </div>
      <CoachBar reference={coachReference} interviewData={interviewData} open={coachOpen} onOpenChange={setCoachOpen} />
    </div>
  )
}

function QuestionCard({
  interview,
  index,
  number,
  question,
  label,
  detail,
  onToggle,
}: {
  interview: Interview
  index: number
  number: string
  question: string
  label: string
  detail: any
  onToggle: (expanded: boolean) => void
}) {
  const [expanded, setExpanded] = useState(false)

  const toggle = () => {
    const nextExpanded = !expanded
    setExpanded(nextExpanded)
    onToggle(nextExpanded)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      toggle()
    }
  }

  const dimensions = [
    'Relevance',
    'Structure',
    'Specificity',
    'Depth',
    'Communication',
  ]
  const improvementItems: Array<{ issue: string; evidence: string; nextStep: string; example: string }> = Array.isArray(detail?.improvements) && detail.improvements.length > 0
    ? detail.improvements.flatMap((item: any) => (
      item && typeof item === 'object'
        ? [{
          issue: typeof item.issue === 'string' ? item.issue : '',
          evidence: typeof item.evidence === 'string' ? item.evidence : '',
          nextStep: typeof item.next_step === 'string' ? item.next_step : '',
          example: typeof item.example === 'string' ? item.example : '',
        }].filter((normalized) => normalized.issue.trim() || normalized.evidence.trim() || normalized.nextStep.trim() || normalized.example.trim())
        : []
    ))
    : (Array.isArray(detail?.areas_to_improve) ? detail.areas_to_improve : [])
      .flatMap((issue: any) => typeof issue === 'string' && issue.trim()
        ? [{ issue, evidence: '', nextStep: typeof detail?.suggested_improvement === 'string' ? detail.suggested_improvement : '', example: '' }]
        : [])
  const feedbackSummary = typeof detail?.summary === 'string' && detail.summary.trim()
    ? detail.summary.trim()
    : typeof detail?.analysis === 'string' && detail.analysis.trim()
      ? detail.analysis.trim()
      : ''
  const dimensionItems = dimensions.flatMap((name) => {
    const item = detail?.dimensions?.[name]
    if (!item || typeof item !== 'object') return []
    const assessment = isAssessmentLevel(item.assessment) ? item.assessment : ''
    const explanation = typeof item.explanation === 'string' ? item.explanation : ''
    return assessment || explanation ? [{ name, assessment, explanation }] : []
  })
  const nextTime = getNextTimeContent(improvementItems, detail?.suggested_improvement)
  const nextTimeTexts = [...nextTime.steps, ...nextTime.examples]
  const visibleFeedbackSummary = removeRepeatedFeedback(feedbackSummary, nextTimeTexts)
  const visibleImprovementDetails = improvementItems.map((item) => ({
    issue: removeRepeatedFeedback(item.issue, nextTimeTexts),
    evidence: removeRepeatedFeedback(item.evidence, nextTimeTexts),
  }))
  const hasFeedback = Boolean(visibleFeedbackSummary || visibleImprovementDetails.some((item) => item.issue || item.evidence))
  const hasNextTime = nextTime.steps.length > 0 || nextTime.examples.length > 0

  return (
    <div
      className={`question-card-wrap ${
        expanded ? 'expanded' : ''
      }`}
    >
      <div
        className="question-card"
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={toggle}
        onKeyDown={handleKeyDown}
      >
        <span className="question-number">{number}:</span>

        <span className="question-text">
          {question}
        </span>

        <span
          className={`assessment-pill ${
            label === 'Needs Improvement'
              ? 'needs-work'
              : ''
          }`}
        >
          {label}
        </span>

        <span
          className={`question-chevron ${
            expanded ? 'open' : ''
          }`}
        >
          <Icon name="chevron" size={17} />
        </span>
      </div>

      {expanded && (
        <div className="inline-detail">
          {detail?.role_status === 'uncertain' && <p className="qa-role-notice">说话人归属不确定，未评价此回答。</p>}
          {(typeof detail?.answer === 'string' && detail.answer.trim()) && (
            <div className="detail-section answer-section reading-prose">
              <div className="eyebrow">YOUR ANSWER</div>
              <p className="answer-verbatim">{detail.answer}</p>
            </div>
          )}

          {(hasFeedback || hasNextTime) && (
            <section className="ai-feedback detail-section">
              {hasFeedback && (
                <div className="ai-feedback-part">
                  <h3>OVERALL FEEDBACK</h3>
                  {visibleFeedbackSummary && <div className="feedback-prose reading-prose"><ReactMarkdown remarkPlugins={[remarkGfm]}>{visibleFeedbackSummary}</ReactMarkdown></div>}
                  {visibleImprovementDetails.filter((item) => item.issue || item.evidence).map((item, index) => (
                    <div className="feedback-evidence reading-prose" key={`${item.issue}-${index}`}>
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{combineIssueAndEvidence(item.issue, item.evidence)}</ReactMarkdown>
                    </div>
                  ))}
                </div>
              )}

              {hasNextTime && (
                <div className="ai-feedback-part next-time">
                  <h3>NEXT TIME</h3>
                  {nextTime.steps.map((step, index) => (
                    <div className="feedback-prose reading-prose next-time-copy" key={`next-step-${index}`}>
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{step}</ReactMarkdown>
                    </div>
                  ))}
                  {nextTime.examples.map((example, index) => (
                    <div className="reference-example reading-prose" key={`next-example-${index}`}>
                      <strong>Reference example — adapt to your real experience</strong>
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{example}</ReactMarkdown>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {dimensionItems.length > 0 && (
            <details className="dimensions-disclosure">
              <summary>Dimensions</summary>
              <div className="dimension-grid">
                {dimensionItems.map(({ name, assessment, explanation }) => (
                  <div className="dimension" key={name}>
                    <span>{name}</span>
                    {assessment && <strong className={assessment === 'Needs Improvement' ? 'dim-needs' : ''}>{assessment}</strong>}
                    {explanation && <p>{explanation}</p>}
                  </div>
                ))}
              </div>
            </details>
          )}
          {hasAssessableAnswer(detail) && typeof detail?.answer === 'string' && detail.answer.trim() && <AnswerReconstruction interview={interview} index={index} question={question || ''} answer={detail?.answer || ''} />}
        </div>
      )}
    </div>
  )
}

type CoachMessage = Omit<StoredCoachMessage, 'id' | 'interviewId' | 'createdAt'>

function trimCoachHistory(messages: CoachMessage[]) {
  const maxChars = 8000
  const recentMessages = messages.filter((message) => !message.error && message.content.trim()).slice(-12)
  const selected: Array<{ role: 'user' | 'assistant'; content: string }> = []
  let remaining = maxChars

  for (const message of [...recentMessages].reverse()) {
    if (remaining <= 0) break
    const content = message.content.length > remaining
      ? message.content.slice(-remaining)
      : message.content
    selected.push({ role: message.role, content })
    remaining -= content.length
  }

  return selected.reverse()
}

function CoachBar({ reference, interviewData, open, onOpenChange }: { reference: string; interviewData: any; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [prompt, setPrompt] = useState('')
  const [messages, setMessages] = useState<CoachMessage[]>([])
  const [loading, setLoading] = useState(false)
  const messagesContainerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let active = true
    const interviewId = interviewData?.id
    if (interviewId) void getCoachMessages(interviewId).then((stored) => {
      if (active) setMessages(stored.map(({ role, content, error, incomplete }) => ({ role, content, error, incomplete })))
    }).catch((error) => console.error('Coach history unavailable:', error))
    return () => { active = false }
  }, [interviewData?.id])

  useEffect(() => {
    if (open) scrollContainerToBottom(messagesContainerRef.current)
  }, [messages, open])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const question = prompt.trim()
    if (!question || loading) return
    const history = trimCoachHistory(messages)
    const qaAnalysis = interviewData.analysis?.qa_analysis
    const questionIndex = /^Question (\d+)$/.exec(reference)
    const referenceDetail = questionIndex && Array.isArray(qaAnalysis)
      ? qaAnalysis[Number(questionIndex[1]) - 1]
      : null
    const coachAnalysis = referenceDetail
      ? { reference_detail: referenceDetail }
      : { qa_analysis: Array.isArray(qaAnalysis) ? qaAnalysis : [] }
    const userMessage: CoachMessage = { role: 'user', content: question }
    const interviewId = interviewData.id as string
    if (!interviewId) {
      setMessages((current) => [...current, { role: 'user', content: question }, { role: 'assistant', content: '此面试记录缺少 ID，无法保存对话。', error: true }])
      return
    }
    const turnId = crypto.randomUUID()
    const userStored: StoredCoachMessage = { ...userMessage, id: `${turnId}:user`, interviewId, createdAt: new Date().toISOString() }
    const assistantId = `${turnId}:assistant`
    let streamedReply = ''
    setMessages((current) => [...current, userMessage, { role: 'assistant', content: '' }])
    void saveCoachMessages([userStored]).catch((error) => console.error('Coach message could not be saved:', error))
    setPrompt('')
    setLoading(true)

    try {
      const response = await fetch('http://127.0.0.1:8000/api/interviews/coach', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question,
          reference,
          history,
          // A focused question has its full Q&A and feedback in referenceDetail.
          // Whole-interview questions carry the transcript once, separately from analysis.
          transcript: referenceDetail ? '' : interviewData.transcript,
          analysis: coachAnalysis,
        }),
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
      await saveCoachMessages([{ id: assistantId, interviewId, role: 'assistant', content: streamedReply, createdAt: new Date().toISOString() }])
    } catch (err) {
      console.error('Coach error:', err)
      const errorMessage = err instanceof Error ? err.message : '回答失败，请重试。'
      setMessages((current) => [...current.slice(0, -1), { role: 'assistant', content: errorMessage, error: true }])
      void saveCoachMessages([{ id: assistantId, interviewId, role: 'assistant', content: streamedReply, error: true, incomplete: true, createdAt: new Date().toISOString() }]).catch((error) => console.error('Coach message could not be saved:', error))
    } finally {
      setLoading(false)
    }
  }

  return <>
    {!open && <button className="coach-launch" onClick={() => onOpenChange(true)}><Icon name="spark" size={17}/> Ask AI Coach</button>}
    {open && <><button className="coach-backdrop" aria-label="关闭 AI Coach" onClick={() => onOpenChange(false)}/><aside className="coach-panel" aria-label="AI Coach chat">
      <header className="coach-header"><div><Icon name="spark" size={17}/><strong>AI Coach</strong></div><button className="coach-close" onClick={() => onOpenChange(false)} aria-label="收起 AI Coach">收起</button></header>
      <div className="coach-session-context">{reference ? `围绕 ${reference} 交流` : '基于整场面试分析交流'}</div>
      <div ref={messagesContainerRef} className="coach-messages" aria-live="polite">
        {messages.length === 0 && <div className="coach-empty">你可以询问回答中的亮点、改进方式，或怎样更清楚地组织表达。</div>}
        {messages.map((message, index) => <div key={index} className={`chat-row ${message.role} ${message.error ? 'chat-error' : ''}`}>
          <div className="chat-bubble reading-prose">{message.role === 'assistant' ? <><ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>{loading && index === messages.length - 1 && <span className="typing-cursor"/>}{message.error && <button className="retry-message" onClick={() => setPrompt(messages[index - 1]?.content || '')}>重试此问题</button>}</> : message.content}</div>
        </div>)}
      </div>
      <form className="coach-composer" onSubmit={handleSubmit}>
        <textarea aria-label="向 AI Coach 提问" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Ask anything about your interview..." />
        <div className="composer-footer"><small>点击发送按钮发送 · Enter 换行</small><button aria-label="发送消息" type="submit" disabled={!prompt.trim() || loading}>{loading ? <span className="spinner"/> : <Icon name="chevron" size={17}/>}</button></div>
      </form>
    </aside></>}
  </>
}

function NotFound() { return <div className="not-found"><h1>Interview workspace</h1><p>This sample page is not available.</p><Link to="/">Back to workspace</Link></div> }

function App() { return <FolderWorkspace><Shell><Routes><Route path="/history" element={<InterviewHistory/>}/><Route path="/" element={<Home/>}/><Route path="/upload" element={<UploadRoute/>}/><Route path="/journey/:id" element={<JourneyOverview/>}/><Route path="/processing" element={<ProcessingRoute/>}/><Route path="/interview/:id" element={<Overview/>}/><Route path="*" element={<NotFound/>}/></Routes></Shell></FolderWorkspace> }

export default App
