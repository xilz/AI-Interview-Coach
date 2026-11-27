import type { Interview, InterviewJourney } from './storage/types'
import type { StorageNotice } from './storage/db'
export function roleKey(role: string | undefined) { return (role ?? '').trim().toLowerCase() }
export function roleGroups(interviews: Interview[], journeys: InterviewJourney[] = []) {
  const groups = new Map<string, { key: string; name: string; count: number }>()
  // Earliest stored record supplies a deterministic display name, independent of list sorting.
  const ordered = [...interviews].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  for (const interview of ordered) {
    const key = roleKey(interview.role)
    if (!key) continue
    const existing = groups.get(key)
    if (existing) existing.count++
    else groups.set(key, { key, name: interview.role.trim(), count: 1 })
  }
  for (const journey of journeys) {
    if (!groups.has(journey.roleKey)) groups.set(journey.roleKey, { key: journey.roleKey, name: journey.role, count: 0 })
  }
  return [...groups.values()]
}
export function filterRoleInterviews(interviews: Interview[], role?: string) {
  return interviews.filter(i => role === undefined || roleKey(i.role) === role).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}
export function roleHistoryLink(role?: string) { return role === undefined ? '/history' : `/history?role=${encodeURIComponent(role)}` }
export function storageNoticeText(notice: StorageNotice) {
  return { upgrade_blocked: '本地数据升级被其他标签页阻塞。请关闭其他面试页面后重试。', version_changed: '本地数据库版本已变化，旧连接已关闭。请重试读取；如仍失败请刷新页面。', connection_terminated: '本地存储连接已中断，请重试读取。' }[notice]
}
