import { useMatches } from 'react-router-dom'
import type { MessageKey } from '../shared/i18n'

const pageLabels: Partial<Record<string, MessageKey>> = {
  dashboard: 'overview',
  candidates: 'candidates',
  candidate: 'candidate',
  'ai-monitor': 'monitor',
  settings: 'settings',
  login: 'login',
  showcase: 'showcase',
  'not-found': 'notFound',
}

export function usePageLabel(): MessageKey {
  const matches = useMatches()
  return pageLabels[matches.at(-1)?.id ?? ''] ?? 'workspace'
}
