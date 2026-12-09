import type { CandidateDetail, CandidateRow, Overview, OverviewRange, Page, PageQuery, ProviderCounts, ResolvedResume, StatusCounts, TaskDetail, TaskQuery } from '../src/data/dashboard-dto'

export type * from '../src/data/dashboard-dto'

export interface DashboardRepository {
  readonly dataClass: 'synthetic' | 'protected'
  overview(range: OverviewRange | undefined, signal: AbortSignal): Promise<Overview>
  candidates(query: PageQuery, signal: AbortSignal): Promise<Page<CandidateRow>>
  candidate(id: string, applicationId: string | undefined, signal: AbortSignal): Promise<CandidateDetail>
  tasks(query: TaskQuery, signal: AbortSignal): Promise<Page<TaskDetail> & { statusCounts: StatusCounts | null; providerCounts: ProviderCounts | null }>
  task(id: string, signal: AbortSignal): Promise<TaskDetail>
  resolveResume(id: string, signal: AbortSignal): Promise<ResolvedResume>
}
