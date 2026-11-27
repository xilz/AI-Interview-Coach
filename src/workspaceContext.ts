import { createContext, useContext } from 'react'
import type { Interview, InterviewJourney } from './storage/types'

export const WorkspaceContext = createContext<{
  interviews: Interview[]
  journeys: InterviewJourney[]
  error: string
  notice: string
  loading: boolean
  refresh: () => Promise<void>
} | null>(null)

export function useWorkspace() {
  const value = useContext(WorkspaceContext)
  if (!value) throw new Error('FolderWorkspace is required')
  return value
}
