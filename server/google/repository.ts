import { ApiError, invalidUpstream } from '../errors'
import type { DashboardRepository } from '../repository'
import { actions, AppsScriptClient } from './apps-script'
import { candidateRow, mapPage, mapProfile, overview, pageSchema, profile, resumeResolution, task, taskPage } from './dto'

const candidatePage = pageSchema(candidateRow)

function unsupported() {
  throw new ApiError(400, 'UNSUPPORTED_QUERY')
}

export function googleRepository(client: AppsScriptClient): DashboardRepository {
  return {
    dataClass: 'protected',
    overview(range, signal) {
      if (range) unsupported()
      return client.data(actions.overview, {}, overview, signal)
    },
    async candidates({ page, pageSize, q }, signal) {
      if (q) unsupported()
      return mapPage(await client.data(actions.candidates, { page, limit: pageSize }, candidatePage, signal))
    },
    async candidate(id, applicationId, signal) {
      const data = await client.data(actions.candidate, { candidate_id: id }, profile, signal)
      return mapProfile(data, id, applicationId)
    },
    async tasks({ page, pageSize, q, provider, status }, signal) {
      if (q || provider || status) unsupported()
      const data = await client.data(actions.tasks, { page, limit: pageSize }, taskPage, signal)
      return { ...mapPage(data), statusCounts: data.status_counts, providerCounts: data.provider_counts }
    },
    async task(id, signal) {
      const data = await client.data(actions.task, { task_id: id }, task, signal)
      if (data.id !== id) throw invalidUpstream()
      return data
    },
    async resolveResume(id, signal) {
      const data = await client.data(actions.resume, { resume_id: id }, resumeResolution, signal)
      if (data.id !== id) throw invalidUpstream()
      return data
    },
  }
}
