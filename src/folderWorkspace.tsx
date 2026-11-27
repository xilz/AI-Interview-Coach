import { readRecoveredStorage } from './storageRefresh'
import { useEffect, useState, useCallback, useRef, type ReactNode } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { readJourneyWorkspace, subscribeStorageNotices } from './storage/db'
import type { Interview, InterviewJourney } from './storage/types'
import { roleGroups, filterRoleInterviews, roleHistoryLink, storageNoticeText } from './folderWorkspaceModel'
import { WorkspaceContext, useWorkspace } from './workspaceContext'
import { JourneyCard, NewJourneyButton, StoredInterviewCard } from './InterviewJourney'
import { Icon } from './Icon'

export function FolderWorkspace({ children }: { children: ReactNode }) {
  const [records, setRecords] = useState<{ interviews: Interview[]; journeys: InterviewJourney[] }>({ interviews: [], journeys: [] })
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(true)
  const noticeVersion = useRef(0)
  const refreshVersion = useRef(0)
  const { pathname } = useLocation()
  const refresh = useCallback(async () => {
    const request = ++refreshVersion.current
    setLoading(true)
    try {
      const { records, clearNotice } = await readRecoveredStorage(readJourneyWorkspace, () => noticeVersion.current)
      if (request !== refreshVersion.current) return
      setRecords(records)
      setError('')
      if (clearNotice) setNotice('')
    } catch (failure) {
      if (request === refreshVersion.current) setError(failure instanceof Error ? failure.message : '无法读取本地历史，请重试。')
    } finally {
      if (request === refreshVersion.current) setLoading(false)
    }
  }, [])
  useEffect(() => {
    const timer = window.setTimeout(() => { void refresh() }, 0)
    return () => window.clearTimeout(timer)
  }, [refresh, pathname])
  useEffect(() => subscribeStorageNotices(value => { noticeVersion.current++; setNotice(storageNoticeText(value)) }), [])
  return <WorkspaceContext.Provider value={{ ...records, error, notice, loading, refresh }}>{children}</WorkspaceContext.Provider>
}
export function StorageBanner() {
  const { error, notice, refresh } = useWorkspace()
  return error || notice ? <div className="storage-banner" role="alert">{notice && <p>{notice}</p>}{error && <p>{error}</p>}<button onClick={() => void refresh()}>重试读取</button></div> : null
}
export function FolderNavigation() {
  const { interviews, journeys } = useWorkspace(); const [params] = useSearchParams()
  return <FolderNavigationView interviews={interviews} journeys={journeys} selection={params.get('role') ?? undefined} />
}
export function FolderNavigationView({ interviews, journeys = [], selection }: { interviews: Interview[]; journeys?: InterviewJourney[]; selection?: string }) {
  const groups = roleGroups(interviews, journeys)
  return <nav className="folder-list" aria-label="岗位方向"><Link className={`folder-item ${selection === undefined ? 'selected' : ''}`} to="/history">All Interviews <span className="folder-count">{interviews.length}</span></Link>{groups.map(g => <Link className={`folder-item ${selection === g.key ? 'selected' : ''}`} to={roleHistoryLink(g.key)} key={g.key}><span className="role-nav-name">{g.name}</span><span className="folder-count">{g.count}</span></Link>)}</nav>
}
export function InterviewHistory() {
  const { interviews, journeys, loading, error, refresh } = useWorkspace()
  const [params] = useSearchParams()
  return <InterviewHistoryView interviews={interviews} journeys={journeys} selection={params.get('role') ?? undefined} loading={loading} error={error} refresh={refresh} />
}

export function InterviewHistoryView({ interviews, journeys = [], selection, loading = false, error = '', refresh }: {
  interviews: Interview[]; journeys?: InterviewJourney[]; selection?: string; loading?: boolean
  error?: string; refresh?: () => Promise<void>
}) {
  const groups = roleGroups(interviews, journeys)
  const records = filterRoleInterviews(interviews, selection)
  const role = groups.find(group => group.key === selection)?.name
  const title = selection === undefined ? 'All Interviews' : selection === '' ? 'Uncategorized' : role ?? '岗位历史'
  const visibleJourneys = journeys.filter(journey => selection === undefined || journey.roleKey === selection)
  const independent = records.filter(interview => !interview.journeyId)

  const counts = new Map<string, number>()
  for (const interview of records) {
    if (interview.journeyId) counts.set(interview.journeyId, (counts.get(interview.journeyId) ?? 0) + 1)
  }
  return <section className="role-history history-workspace">
    {selection !== undefined && <div className="workspace-crumb"><Icon name="folder" size={16} /><Link to="/history">历史记录</Link></div>}
    <header className="workspace-heading">
      <div className="workspace-heading-info">
        <h1 tabIndex={-1} data-workspace-focus>{title}</h1>
        <p>{visibleJourneys.length} 个招聘流程 · {records.length} 场面试</p>
      </div>
      <Link className="primary-button" to={role ? `/upload?role=${encodeURIComponent(role)}` : '/upload'}><Icon name="plus" size={17} />新建面试</Link>
    </header>
    {loading && !interviews.length && !journeys.length ? <p className="workspace-empty" role="status">正在读取历史记录…</p>
      : error ? <p className="workspace-empty">历史记录暂不可用，请使用上方提示重试。</p> : <>
        <section className="workspace-section workspace-journeys">
          <div className="workspace-section-heading">
            <div><h2>招聘流程 <span>{visibleJourneys.length}</span></h2><p>集中管理同一次招聘中的多轮面试。</p></div>
            {refresh && selection !== '' && <NewJourneyButton key={selection ?? '/history'} role={role} refresh={refresh} />}
          </div>
          {visibleJourneys.length ? <ul className="workspace-journey-grid">
            {visibleJourneys.map(journey => <JourneyCard key={journey.id} journey={journey} count={counts.get(journey.id) ?? 0}
              showRole={selection === undefined} refresh={refresh} />)}
          </ul> : <p className="workspace-empty">还没有招聘流程。</p>}
        </section>
        <section className="workspace-section">
          <div className="workspace-section-heading">
            <div><h2>独立面试 <span>{independent.length}</span></h2><p>尚未归入招聘流程的面试记录。</p></div>
          </div>
          {independent.length ? <ul className="workspace-interviews">{independent.map(interview =>
            <StoredInterviewCard key={interview.id} interview={interview} journeys={journeys} refresh={refresh} showRole={selection === undefined} />
          )}</ul> : <p className="workspace-empty">{records.length ? '没有独立面试。' : '还没有面试记录。'}</p>}
        </section>
      </>}
  </section>
}
