import { useSyncExternalStore } from 'react'

const active = new Map<string, number>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function beginAnalysisActivity(id: string) {
  active.set(id, (active.get(id) ?? 0) + 1)
  listeners.forEach(listener => listener())
  let released = false
  return () => {
    if (released) return
    released = true
    const count = active.get(id) ?? 0
    if (count > 1) active.set(id, count - 1)
    else active.delete(id)
    listeners.forEach(listener => listener())
  }
}

export function useAnalysisActive(id: string) {
  return useSyncExternalStore(subscribe, () => active.has(id), () => false)
}
