export function normalizeUploadRole(role: string): string { return role.trim() }
export function uploadRoleError(role: string): string {
  return normalizeUploadRole(role) ? '' : '请填写有效的 Target Role（岗位名称），不能只输入空格。'
}
