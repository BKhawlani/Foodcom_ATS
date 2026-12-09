import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { compareApplications } from '../src/data/dashboard-repository'
import { createSyntheticSnapshot } from '../src/data/synthetic-recruitment'
import type { AIQueueTask, Candidate } from '../src/domain/recruitment'
import { buildCandidateRows, emptyFilters, filterCandidateRows } from '../src/features/candidates/candidate-model'
import { overviewProjection } from '../src/features/overview/overview-model'
import { buildQueue, filterQueue } from '../src/features/ai-monitor/queue-model'
import { ApiError, missingRecord } from './errors'
import type { CandidateIdentity, CandidateRow, DashboardRepository, PageQuery, TaskDetail } from './repository'
import type { ResumeStorage } from './storage'

function identity(candidate: Candidate): CandidateIdentity {
  return {
    id: candidate.id, language: candidate.language ?? null,
    submitted: { ...candidate.submitted, country: candidate.submitted.country ?? null, nationality: candidate.submitted.nationality ?? null },
  }
}

function taskDetail(task: AIQueueTask, owner: { candidate: Candidate; applicationId: string } | undefined): TaskDetail {
  return {
    ...task, model: task.model ?? null, candidateId: owner?.candidate.id ?? null, candidateName: owner?.candidate.submitted.name ?? null,
    candidateLanguage: owner?.candidate.language ?? null, applicationId: owner?.applicationId ?? null,
  }
}

export function mockProviders(assetDirectory: string, snapshot = createSyntheticSnapshot()): {
  repository: DashboardRepository; storage: ResumeStorage
} {
  const queue = buildQueue(snapshot)
  const candidates = buildCandidateRows(snapshot).sort((a, b) =>
    (b.appliedAt ?? '').localeCompare(a.appliedAt ?? '') || a.candidate.id.localeCompare(b.candidate.id))
  const resumes = new Map(snapshot.candidates.flatMap(({ candidate, applications }) =>
    applications.map(({ application, resume }) => [resume.id as string, { resume, candidate, application }] as const)))

  function page<T>(items: T[], { page, pageSize }: PageQuery) {
    return {
      items: items.slice((page - 1) * pageSize, page * pageSize), page, pageSize,
      total: items.length, totalPages: Math.ceil(items.length / pageSize), asOf: snapshot.asOf,
    }
  }

  return {
    repository: {
      dataClass: 'synthetic',
      async overview(range = '30') {
        return overviewProjection(snapshot, range)
      },
      async candidates(query) {
        const rows = filterCandidateRows(candidates, query.q ?? '', emptyFilters).map((row): CandidateRow => ({
          id: row.candidate.id, language: row.candidate.language ?? null, ...identity(row.candidate).submitted,
          currentTitle: row.title, preferredField: row.preferredField, yearsOfExperience: row.experience,
          education: row.education, specialization: row.specialization, skills: row.resume?.extracted?.skills ? row.skills : null,
          applicationCount: row.applicationCount, latestApplicationId: row.applicationId, resumeId: row.resume?.id ?? null,
          appliedAt: row.appliedAt, analysisStatus: row.resume?.status ?? null,
        }))
        return page(rows, query)
      },
      async candidate(id, applicationId) {
        const found = snapshot.candidates.find(({ candidate }) => candidate.id === id)
        if (!found) throw missingRecord()
        const applications = [...found.applications].sort((a, b) => compareApplications(a.application, b.application))
        const selected = applications.find(({ application }) => application.id === applicationId) ?? applications[0]
        const extracted = selected?.resume.extracted
        const analysis = queue.rows.filter(({ task }) => task.resumeId === selected?.resume.id)
          .sort((a, b) => b.task.queuedAt.localeCompare(a.task.queuedAt))[0]
        const stableOrder = [...snapshot.candidates].sort((a, b) => a.candidate.id.localeCompare(b.candidate.id))
        const index = stableOrder.indexOf(found)
        return {
          candidate: identity(found.candidate), totalApplications: applications.length,
          applications: applications.map(({ application, resume }) => ({
            id: application.id, candidateId: id, submittedAt: application.submittedAt, preferredField: application.preferredField,
            status: application.status ?? null,
            resume: {
              id: resume.id, fileName: resume.fileName, language: resume.language, status: resume.status, provider: resume.provider,
              analyzedAt: resume.analyzedAt, contentAvailable: resume.id !== 'resume-18-1',
            },
          })),
          selectedApplicationId: selected?.application.id ?? null,
          latestApplicationId: applications[0]?.application.id ?? null,
          extraction: selected && extracted ? { resumeId: selected.resume.id, language: selected.resume.language, ...extracted } : null,
          analysis: analysis ? taskDetail(analysis.task, analysis.owner) : null,
          navigation: { previousId: stableOrder[index - 1]?.candidate.id ?? null, nextId: stableOrder[index + 1]?.candidate.id ?? null, source: 'default' },
        }
      },
      async tasks(query) {
        const items = filterQueue(queue.rows, query.q ?? '', query.status ?? '', query.provider ?? '')
          .sort((a, b) => b.task.queuedAt.localeCompare(a.task.queuedAt) || a.task.id.localeCompare(b.task.id))
          .map(({ task, owner }) => taskDetail(task, owner))
        return { ...page(items, query), statusCounts: queue.statuses, providerCounts: queue.providers }
      },
      async task(id) {
        const found = queue.rows.find(({ task }) => task.id === id)
        if (!found) throw missingRecord()
        return taskDetail(found.task, found.owner)
      },
      async resolveResume(id) {
        const found = resumes.get(id)
        if (!found) throw missingRecord()
        const info = await stat(join(assetDirectory, `${found.resume.id}.pdf`)).catch(() => null)
        if (!info?.isFile()) throw new ApiError(404, 'PDF_UNAVAILABLE')
        return {
          id, candidateId: found.candidate.id, fileName: found.resume.fileName, storageKey: found.resume.id,
          mimeType: 'application/pdf', fileSize: info.size, pageCount: null, uploadedAt: null,
        }
      },
    },
    storage: {
      async open(resume, range, signal) {
        const found = resumes.get(resume.storageKey)
        if (!found) throw missingRecord()
        return createReadStream(join(assetDirectory, `${found.resume.id}.pdf`), { ...range, signal })
      },
    },
  }
}
