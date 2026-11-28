import { CoachBar } from './CoachBar'
import { useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { assignInterviewToJourney, createJourney, deleteInterview, deleteJourney, updateJourney } from './storage/db'
import { clearLegacyInterviewCopies } from './storage/migrate'
import type { Interview, InterviewJourney } from './storage/types'
import { roleHistoryLink, roleKey } from './folderWorkspaceModel'
import { journeyLink, journeyUploadLink } from './journeyModel'
import { useWorkspace } from './workspaceContext'
import { getSummaryPoints } from './reviewFormatting'
import { Icon } from './Icon'
import { MoreMenu, WorkspaceDialog } from './WorkspaceControls'
import { useAnalysisActive } from './analysisActivity'

type JourneyFields = Pick<InterviewJourney, 'name' | 'role' | 'company' | 'defaultJd'>

function useJourneyAction() {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  async function run(action: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try { await action() }
    catch (failure) { setError(failure instanceof Error ? failure.message : '操作失败，请重试。') }
    finally { lock.current = false; setBusy(false) }
  }
  return { run, busy, error }
}

function JourneyFieldsEditor({ initial, fixedRole, disabled }: {
  initial: Partial<JourneyFields>; fixedRole?: string; disabled?: boolean
}) {
  return <fieldset className="journey-fields" disabled={disabled}>
    <label>流程名称<input name="name" required defaultValue={initial.name} /></label>
    <label>所属岗位<input name="role" required defaultValue={fixedRole ?? initial.role} readOnly={fixedRole !== undefined} /></label>
    <label>公司<input name="company" defaultValue={initial.company} /></label>
    <label>默认 JD<textarea name="defaultJd" rows={4} defaultValue={initial.defaultJd} /></label>
  </fieldset>
}

function readFields(form: HTMLFormElement): JourneyFields {
  const data = new FormData(form)
  return {
    name: String(data.get('name') ?? ''),
    role: String(data.get('role') ?? ''),
    company: String(data.get('company') ?? ''),
    defaultJd: String(data.get('defaultJd') ?? ''),
  }
}

export function JourneyForm({ initial, fixedRole, interview, existing, onSaved, onCancel }: {
  initial: Partial<JourneyFields>; fixedRole?: string; interview?: Interview; existing?: InterviewJourney
  onSaved: (journey: InterviewJourney) => void | Promise<void>; onCancel: () => void
}) {
  const { run, busy, error } = useJourneyAction()
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const details = readFields(event.currentTarget)
    void run(async () => {
      const journey = existing ? await updateJourney(existing.id, details) : await createJourney(details, interview?.id)
      await onSaved(journey)
    })
  }
  return <WorkspaceDialog title={existing ? '编辑招聘流程' : interview ? '从此面试创建流程' : '新建招聘流程'}
    subject={existing ? existing.name : interview ? interviewDescription(interview) : fixedRole}
    busy={busy} error={error} confirm={existing ? '保存修改' : '创建流程'} onCancel={onCancel} onSubmit={submit}>
    <JourneyFieldsEditor initial={initial} fixedRole={fixedRole} disabled={busy} />
  </WorkspaceDialog>
}

function focusWorkspaceAfterRefresh() {
  requestAnimationFrame(() => {
    if (document.activeElement === document.body) {
      document.querySelector<HTMLElement>('[data-workspace-focus]')?.focus({ preventScroll: true })
    }
  })
}

function interviewDescription(interview: Interview) {
  return `${interview.round || '未填写轮次'} · ${interview.company || '未填写公司'}`
}

function formatDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString()
}

function FolderMark() {
  return <span className="workspace-folder-mark"><Icon name="folder" size={22} /></span>
}

export function NewJourneyButton({ role, refresh }: { role?: string; refresh: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  return <>
    <button className="secondary-button workspace-new-journey" type="button" onClick={() => setOpen(true)}><Icon name="plus" size={16} />新建流程</button>
    {open && <JourneyForm initial={{}} fixedRole={role} onCancel={() => setOpen(false)} onSaved={async journey => {
      setOpen(false)
      await refresh()
      navigate(journeyLink(journey.id))
    }} />}
  </>
}

function JourneyDeleteDialog({ journey, count, onCancel, onDeleted }: {
  journey: InterviewJourney; count: number; onCancel: () => void; onDeleted: () => Promise<void>
}) {
  const [deleteMembers, setDeleteMembers] = useState(false)
  const { run, busy, error } = useJourneyAction()
  return <WorkspaceDialog title="删除招聘流程" subject={journey.name} busy={busy} error={error} danger
    confirm={deleteMembers ? '永久删除流程及面试' : '删除流程'} onCancel={onCancel} onSubmit={event => {
      event.preventDefault()
      void run(async () => {
        const removed = await deleteJourney(journey.id, deleteMembers, deleteMembers ? journey.revision : undefined)
        await clearLegacyInterviewCopies(removed)
        await onDeleted()
      })
    }}>
    <p className="workspace-dialog-copy">默认保留其中 {count} 场面试，并将它们移回岗位下的独立面试。</p>
    <label className="workspace-delete-option"><input type="checkbox" checked={deleteMembers} disabled={busy}
      onChange={event => setDeleteMembers(event.target.checked)} /> 同时永久删除全部面试、复盘、回答优化和 Coach 对话</label>
    {deleteMembers && <p className="workspace-delete-warning">此操作不可撤销。请确认要删除这 {count} 场面试及其本地数据。</p>}
  </WorkspaceDialog>
}

function JourneyActions({ journey, count, refresh, returnToRole }: {
  journey: InterviewJourney; count: number; refresh: () => Promise<void>; returnToRole?: boolean
}) {
  // Capture the revision and affected count together when the confirmation opens.
  const [action, setAction] = useState<{ mode: 'edit' } | { mode: 'delete'; journey: InterviewJourney; count: number }>()
  const navigate = useNavigate()
  const close = () => setAction(undefined)
  return <>
    <MoreMenu label={`管理流程：${journey.name}`} items={[
      { label: '追加面试', to: journeyUploadLink(journey.id) },
      { label: '编辑流程', action: () => setAction({ mode: 'edit' }) },
      { label: '删除流程', danger: true, action: () => setAction({ mode: 'delete', journey, count }) },
    ]} />
    {action?.mode === 'edit' && <JourneyForm initial={journey} existing={journey} fixedRole={journey.role}
      onCancel={close} onSaved={async () => { close(); await refresh() }} />}
    {action?.mode === 'delete' && <JourneyDeleteDialog journey={action.journey} count={action.count} onCancel={close}
      onDeleted={async () => { close(); await refresh(); if (returnToRole) navigate(roleHistoryLink(journey.roleKey)); focusWorkspaceAfterRefresh() }} />}
  </>
}

export function JourneyCard({ journey, count, showRole, refresh }: {
  journey: InterviewJourney; count: number; showRole: boolean; refresh?: () => Promise<void>
}) {
  const updated = formatDate(journey.updatedAt)
  return <li className="workspace-journey-card">
    <Link className="workspace-journey-body" to={journeyLink(journey.id)}>
      <FolderMark />
      <h3>{journey.name}</h3>
      <p>{journey.company || '未填写公司'}{showRole && ` · ${journey.role}`}</p>
      <div className="workspace-journey-meta">
        <span>{count} 场面试</span>
        {updated && <time dateTime={journey.updatedAt}>更新于 {updated}</time>}
        <span aria-hidden="true" className="workspace-card-arrow">↗</span>
      </div>
    </Link>
    {refresh && <JourneyActions journey={journey} count={count} refresh={refresh} />}
  </li>
}

function InterviewActionDialog({ action, interview, targets, onCancel, onSaved }: {
  action: 'move' | 'detach' | 'delete'; interview: Interview; targets: InterviewJourney[]
  onCancel: () => void; onSaved: () => Promise<void>
}) {
  const [targetId, setTargetId] = useState('')
  const { run, busy, error } = useJourneyAction()
  const moving = action === 'move'
  const deleting = action === 'delete'
  const title = moving ? (interview.journeyId ? '移至其他流程' : '移入已有流程') : deleting ? '删除面试' : '移出当前流程'
  return <WorkspaceDialog title={title} subject={interviewDescription(interview)} danger={deleting}
    confirm={deleting ? '永久删除面试' : moving ? '确认移动' : '确认移出'} busy={busy} error={error}
    disabled={moving && !targets.some(target => target.id === targetId)} onCancel={onCancel} onSubmit={event => {
      event.preventDefault()
      if (moving && !targets.some(target => target.id === targetId)) return
      void run(async () => {
        if (deleting) {
          await deleteInterview(interview.id)
          await clearLegacyInterviewCopies([interview.id])
        } else await assignInterviewToJourney(interview.id, moving ? targetId : undefined)
        await onSaved()
      })
    }}>
    {moving ? <label className="workspace-dialog-field">目标流程
      <select required value={targetId} disabled={busy} onChange={event => setTargetId(event.target.value)}>
        <option value="">选择同岗位流程</option>
        {targets.map(journey => <option key={journey.id} value={journey.id}>{journey.name}{journey.company && ` · ${journey.company}`}</option>)}
      </select>
    </label> : <p className="workspace-dialog-copy">{deleting
      ? '此操作不可撤销。这场面试的复盘、回答优化和 Coach 对话也会一并删除。'
      : '这场面试将回到岗位下的独立面试，原有复盘和对话会保留。'}</p>}
  </WorkspaceDialog>
}

function InterviewActions({ interview, journeys, refresh }: {
  interview: Interview; journeys: InterviewJourney[]; refresh: () => Promise<void>
}) {
  const [action, setAction] = useState<'move' | 'detach' | 'create' | 'delete'>()
  const navigate = useNavigate()
  const targets = journeys.filter(journey => journey.roleKey === roleKey(interview.role) && journey.id !== interview.journeyId)
  const close = () => setAction(undefined)
  async function saved() { close(); await refresh(); focusWorkspaceAfterRefresh() }
  return <>
    <MoreMenu label={`管理面试：${interviewDescription(interview)}`} items={[
      { label: interview.journeyId ? '移至其他流程' : '移入已有流程', disabled: !targets.length, action: () => setAction('move') },
      interview.journeyId
        ? { label: '移出当前流程', action: () => setAction('detach') }
        : { label: '从此面试创建流程', disabled: !roleKey(interview.role), action: () => setAction('create') },
      { label: '删除面试', danger: true, action: () => setAction('delete') },
    ]} />
    {action === 'create' && <JourneyForm initial={{ company: interview.company, defaultJd: interview.jd }}
      fixedRole={interview.role} interview={interview} onCancel={close}
      onSaved={async journey => { await saved(); navigate(journeyLink(journey.id)) }} />}
    {action && action !== 'create' && <InterviewActionDialog action={action} interview={interview}
      targets={targets} onCancel={close} onSaved={saved} />}
  </>
}

export function StoredInterviewCard({ interview, showSummary, showRole, journeys = [], refresh }: {
  interview: Interview; showSummary?: boolean; showRole?: boolean; journeys?: InterviewJourney[]; refresh?: () => Promise<void>
}) {
  const active = useAnalysisActive(interview.id)
  const date = formatDate(interview.createdAt)
  const summary = interview.analysis?.overall_summary
  const storedPoints = getSummaryPoints(interview.analysis?.overall_summary_points, undefined)
  const status = active ? { text: '分析中', tone: 'active', icon: 'clock' }
    : interview.status === 'analyzed' ? { text: '复盘完成', tone: 'done', icon: 'check' }
    : interview.status === 'analysis_failed' ? { text: '分析失败', tone: 'error', icon: 'alert' }
    : interview.status === 'transcription_failed' ? { text: '转录失败', tone: 'error', icon: 'alert' }
    : { text: '待继续分析', tone: 'pending', icon: 'clock' }
  return <li className="workspace-interview-card">
    <Link className="workspace-interview-body" to={`/interview/${encodeURIComponent(interview.id)}`}>
      <span className="workspace-file-mark"><Icon name="file" size={19} /></span>
      <div className="workspace-interview-info">
        <h3>{interview.round || '未填写轮次'}</h3>
        <p>
          <span>{interview.company || '未填写公司'}</span>
          {showRole && interview.role?.trim() && <span>{interview.role}</span>}
          {date && <time dateTime={interview.createdAt}>{date}</time>}
        </p>
      </div>
      <span className={`workspace-status workspace-status-${status.tone}`}><Icon name={status.icon} size={15} />{status.text}</span>
    </Link>
    {refresh && <InterviewActions interview={interview} journeys={journeys} refresh={refresh} />}
    {showSummary && ((typeof summary === 'string' && !!summary.trim()) || storedPoints.length > 0) && <div className="workspace-interview-extra">
      {typeof summary === 'string' && summary.trim()
        ? <p className="journey-summary">{summary}</p>
        : <ul className="journey-summary">{storedPoints.map((point, index) => <li key={index}>{point.title && <strong>{point.title} </strong>}{point.detail}</li>)}</ul>}
    </div>}
    {showSummary && interview.jd?.trim() && <details className="workspace-interview-extra workspace-jd"><summary>本场面试 JD</summary><p>{interview.jd}</p></details>}
    {!active && interview.status !== 'analyzed' && interview.transcript?.trim() && <Link className="workspace-interview-extra workspace-retry"
      to={`/processing?interview=${encodeURIComponent(interview.id)}`}>从已保存转录继续分析 <span aria-hidden="true">→</span></Link>}
  </li>
}

export function JourneyOverview() {
  const { id } = useParams()
  const [openJourneyCoach, setOpenJourneyCoach] = useState<string>()
  const { interviews, journeys, loading, error, refresh } = useWorkspace()
  const journey = journeys.find(item => item.id === id)
  if (error || !journey) return <section className="role-history">
    <Link to="/history">返回历史记录</Link>
    <p role="status">{error ? '招聘流程暂不可用。' : loading ? '正在读取招聘流程…' : '找不到此招聘流程。'}</p>
  </section>

  const members = interviews.filter(item => item.journeyId === journey.id)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  const rounds = [...new Set(members.map(item => item.round).filter(Boolean))]
  return <section className="role-history history-workspace">
    <div className="workspace-crumb"><Link to="/history">历史记录</Link><span aria-hidden="true">›</span><Link to={roleHistoryLink(journey.roleKey)}>{journey.role}</Link></div>
    <header className="workspace-heading workspace-overview-heading">
      <FolderMark />
      <div className="workspace-heading-info">
        <h1 tabIndex={-1} data-workspace-focus>{journey.name}</h1>
        <p>{journey.company || '未填写公司'}</p>
      </div>
      <Link className="primary-button" to={journeyUploadLink(journey.id)}><Icon name="plus" size={17} />追加面试</Link>
      <button className="secondary-button journey-coach-entry" onClick={() => setOpenJourneyCoach(journey.id)}><Icon name="spark" size={17} />AI Coach</button>
      <JourneyActions key={journey.id} journey={journey} count={members.length} refresh={refresh} returnToRole />
    </header>
    <div className="workspace-overview-meta"><strong>{members.length} 场面试</strong>{rounds.length > 0 && <span>{rounds.join(' · ')}</span>}</div>
    {journey.defaultJd.trim() && <details className="workspace-jd workspace-overview-jd"><summary>默认 JD</summary><p>{journey.defaultJd}</p></details>}
    <section className="workspace-section">
      <div className="workspace-section-heading"><h2>面试时间线</h2></div>
      {!members.length ? <p className="workspace-empty">此流程还没有面试。</p> : <ol className="workspace-interviews">
        {members.map(interview => <StoredInterviewCard key={interview.id} interview={interview} journeys={journeys} showSummary refresh={refresh} />)}
      </ol>}
    </section>
    <div className="journey-coach">
      <CoachBar key={journey.id} journey={journey} members={members} open={openJourneyCoach === journey.id}
        onOpenChange={open => setOpenJourneyCoach(open ? journey.id : undefined)} />
    </div>
  </section>
}
