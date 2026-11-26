import { readRecoveredStorage } from './storageRefresh'
import { createContext, useContext, useEffect, useState, useCallback, useRef, type ReactNode } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { listInterviews, subscribeStorageNotices } from './storage/db'
import type { Interview } from './storage/types'
import { roleKey, roleGroups, filterRoleInterviews, roleHistoryLink, storageNoticeText } from './folderWorkspaceModel'
const Context = createContext<{ interviews: Interview[]; error: string; notice: string; loading: boolean; refresh: () => Promise<void> } | null>(null)
export function FolderWorkspace({ children }: { children: ReactNode }) {
  const [interviews, setInterviews] = useState<Interview[]>([])
  const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [loading, setLoading] = useState(true)
  const noticeVersion = useRef(0)
  const refreshVersion = useRef(0)
  const location = useLocation()
  const refresh = useCallback(async () => {
    const request = ++refreshVersion.current
    setLoading(true)
    try {
      const { records, clearNotice } = await readRecoveredStorage(listInterviews, () => noticeVersion.current)
      if (request !== refreshVersion.current) return
      setInterviews(records); setError('')
      if (clearNotice) setNotice('')
    }
    catch (e) { if (request === refreshVersion.current) setError(e instanceof Error ? e.message : '无法读取本地历史，请重试。') }
    finally { if (request === refreshVersion.current) setLoading(false) }
  }, [])
  useEffect(() => { void refresh() }, [refresh, location.pathname])
  useEffect(() => subscribeStorageNotices(value => { noticeVersion.current++; setNotice(storageNoticeText(value)) }), [])
  return <Context.Provider value={{ interviews, error, notice, loading, refresh }}>{children}</Context.Provider>
}
function useWorkspace() { const value = useContext(Context); if (!value) throw new Error('FolderWorkspace is required'); return value }
export function StorageBanner() {
  const { error, notice, refresh } = useWorkspace()
  return error || notice ? <div className="storage-banner" role="alert">{notice && <p>{notice}</p>}{error && <p>{error}</p>}<button onClick={() => void refresh()}>重试读取</button></div> : null
}
export function FolderNavigation() {
  const { interviews } = useWorkspace(); const [params] = useSearchParams()
  return <FolderNavigationView interviews={interviews} selection={params.get('role') ?? undefined} />
}
export function FolderNavigationView({ interviews, selection }: { interviews: Interview[]; selection?: string }) {
  const groups = roleGroups(interviews)
  return <nav className="folder-list" aria-label="岗位方向"><Link className={`folder-item ${selection === undefined ? 'selected' : ''}`} to="/history">All Interviews <span className="folder-count">{interviews.length}</span></Link><Link className={`folder-item ${selection === '' ? 'selected' : ''}`} to={roleHistoryLink('')}>Uncategorized <span className="folder-count">{interviews.filter(i => !roleKey(i.role)).length}</span></Link>{groups.map(g => <Link className={`folder-item ${selection === g.key ? 'selected' : ''}`} to={roleHistoryLink(g.key)} key={g.key}><span className="role-nav-name">{g.name}</span><span className="folder-count">{g.count}</span></Link>)}</nav>
}
export function InterviewHistory() {
  const { interviews, loading, error } = useWorkspace(); const [params] = useSearchParams()
  return <InterviewHistoryView interviews={interviews} selection={params.get('role') ?? undefined} loading={loading} error={error} />
}
export function InterviewHistoryView({ interviews, selection, loading = false, error = '' }: { interviews: Interview[]; selection?: string; loading?: boolean; error?: string }) {
  const groups = roleGroups(interviews); const records = filterRoleInterviews(interviews, selection)
  const title = selection === undefined ? 'All Interviews' : selection === '' ? 'Uncategorized' : groups.find(g => g.key === selection)?.name ?? '岗位历史'
  return <section className="role-history">
      <div className="role-results"><div className="role-results-heading"><h2>{title}</h2><span>{records.length} 场面试</span></div>
      {loading ? <p className="role-empty" role="status">正在读取历史记录…</p> : error ? <p className="role-empty">历史记录暂不可用，请使用上方提示重试。</p> : !records.length ? <div className="role-empty" role="status"><div className="role-empty-mark">↗</div><h3>{interviews.length ? '这个岗位下还没有面试' : '你的下一次复盘，从这里开始'}</h3><p>上传录音并填写 Target Role，面试将自动归入对应岗位。</p><Link to="/upload">上传第一场面试 →</Link></div> : <ul className="role-interviews">{records.map(i => <li key={i.id}><Link className="role-interview-card" to={`/interview/${encodeURIComponent(i.id)}`}><div className="role-interview-top"><span className="role-company">{i.company || '未填写公司'}</span><time>{new Date(i.updatedAt).toLocaleDateString()}</time></div><h3>{i.role?.trim() || '未填写岗位'}</h3><div className="role-interview-meta"><span>{i.round || '未填写轮次'}</span><span>{({ analyzed: '复盘已完成', analyzing: '分析中', transcribed: '已转录', analysis_failed: '分析待重试', transcription_failed: '转录失败' })[i.status]}</span><span className="role-card-arrow">查看复盘 ↗</span></div></Link></li>)}</ul>}
      </div></section>
}
