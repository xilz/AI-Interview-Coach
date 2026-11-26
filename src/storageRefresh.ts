// Only a successful read with no newer connection notice can dismiss the warning.
export async function readRecoveredStorage<T>(read: () => Promise<T>, noticeVersion: () => number) {
  const before = noticeVersion()
  const records = await read()
  return { records, clearNotice: before === noticeVersion() }
}
