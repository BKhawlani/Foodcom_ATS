import { z } from 'zod'
import type { OverviewRange, Page, PageQuery, TaskQuery } from './dashboard-dto'

const mode = typeof document === 'undefined' ? null : document.querySelector('meta[name="foodcom-dashboard-mode"]')?.getAttribute('content')
export const googleMode = mode === 'google'
export const apiMode = googleMode || mode === 'synthetic-api'
export const apiSessionExpired = 'foodcom:api-session-expired'
const root = '/api/dashboard'
const resource = (id: string) => encodeURIComponent(id)

export class DashboardApiError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code) }
}

async function json<T>(path: string, schema: z.ZodType<T>, init: RequestInit = {}, expire = true): Promise<T> {
  const timeout = AbortSignal.timeout(15_000)
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  const response = await fetch(root + path, {
    ...init, signal, credentials: 'same-origin', redirect: 'error',
    headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
  })
  if (response.status === 401 && expire && typeof window !== 'undefined') window.dispatchEvent(new Event(apiSessionExpired))
  if (response.status === 204 && response.ok) return schema.parse(undefined)
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const error = z.object({ error: z.object({ code: z.string().regex(/^[A-Z_]{1,64}$/) }) }).safeParse(body)
    throw new DashboardApiError(response.status, error.data?.error.code ?? 'REQUEST_FAILED')
  }
  const result = z.object({ schemaVersion: z.literal(1), data: schema }).safeParse(body)
  if (!result.success) throw new DashboardApiError(502, 'INVALID_RESPONSE')
  return result.data.data
}

function url(path: string, params: Record<string, string | number | undefined>) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') query.set(key, String(value))
  return query.size ? `${path}?${query}` : path
}

const instant = z.iso.datetime({ offset: true })
const text = z.string().nullable()
const number = z.number().finite().nonnegative().nullable()
const integer = z.int().nonnegative()
const count = integer.nullable()
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
const locale = z.enum(['ar', 'en']).nullable()
const status = z.enum(['pending', 'processing', 'completed', 'retrying', 'failed']).nullable()
const provider = z.enum(['gemini', 'nvidia']).nullable()
const timestamp = instant.nullable()
const fields = { name: z.string(), email: text, phone: text, city: text, country: text, nationality: text }
const statusCounts = z.object({ pending: count, processing: count, completed: count, retrying: count, failed: count }).nullable()
const providerCounts = z.object({ gemini: count, nvidia: count, unassigned: count }).nullable()
const overview = z.object({
  asOf: timestamp, reportingTimeZone: text, range: z.enum(['7', '30', '90', 'all']).nullable(), bucketDays: z.int().positive().nullable(),
  totalCandidates: count, newApplications: count, analyzedResumes: count, awaitingResumes: count,
  activity: z.array(z.object({ date: z.iso.date(), count: integer })).nullable(),
  fields: z.array(z.object({ field: z.string(), count: integer })).nullable(), statusCounts,
  recent: z.array(z.object({
    candidateId: id, candidateName: z.string(), candidateLanguage: locale, applicationId: id, submittedAt: instant,
    preferredField: text, currentTitle: text, resumeId: id.nullable(), resumeLanguage: locale, analysisStatus: status,
  })).nullable(),
})
const candidate = z.object({
  id, language: locale, ...fields, currentTitle: text, preferredField: text, yearsOfExperience: number,
  education: text, specialization: text, skills: z.array(z.string()).nullable(), applicationCount: count,
  latestApplicationId: id.nullable(), resumeId: id.nullable(), appliedAt: timestamp, analysisStatus: status,
})
const task = z.object({
  id, resumeId: id.nullable(), candidateId: id.nullable(), candidateName: text, candidateLanguage: locale,
  applicationId: id.nullable(), status, provider, attempts: count, queuedAt: timestamp, startedAt: timestamp,
  finishedAt: timestamp, retryAt: timestamp, model: text, lastErrorCode: text,
})
const resume = z.object({
  id, fileName: text, language: locale, status, provider, analyzedAt: timestamp, contentAvailable: z.boolean().nullable(),
})
const application = z.object({
  id, candidateId: id, submittedAt: timestamp, preferredField: text,
  status: z.enum(['received', 'underReview', 'closed']).nullable(), resume: resume.nullable(),
})
const extraction = z.object({
  resumeId: id, language: locale, currentTitle: text, summary: text, yearsOfExperience: number,
  experience: z.array(z.object({ title: z.string(), employer: text, start: text, end: text, description: text })).nullable(),
  education: z.array(z.object({ qualification: z.string(), level: z.enum(['secondary', 'diploma', 'bachelor', 'master', 'doctorate']).optional(),
    specialization: text, institution: text, completionYear: count })).nullable(),
  skills: z.array(z.object({ name: z.string() })).nullable(),
  certifications: z.array(z.object({ name: z.string(), issuer: text, issuedOn: text })).nullable(),
  languages: z.array(z.object({ name: z.string(), proficiency: text })).nullable(),
})
const profile = z.object({
  candidate: z.object({ id, language: locale, submitted: z.object(fields) }),
  totalApplications: integer, applications: z.array(application), selectedApplicationId: id.nullable(), latestApplicationId: id.nullable(),
  extraction: extraction.nullable(), analysis: task.nullable(),
  navigation: z.object({ previousId: id.nullable(), nextId: id.nullable(), source: z.enum(['default', 'view']) }).nullable(),
}).refine(({ candidate, applications, selectedApplicationId, latestApplicationId, extraction, analysis }) => {
  const selected = applications.find((item) => item.id === selectedApplicationId)
  return applications.every((item) => item.candidateId === candidate.id) &&
    (!selectedApplicationId || Boolean(selected)) &&
    (!latestApplicationId || applications.some((item) => item.id === latestApplicationId)) &&
    (!extraction || extraction.resumeId === selected?.resume?.id) &&
    (!analysis || analysis.resumeId === selected?.resume?.id && (!analysis.candidateId || analysis.candidateId === candidate.id))
})
const page = <T extends z.ZodType>(item: T) => z.object({
  items: z.array(item).max(50), page: z.int().positive(), pageSize: z.int().positive().max(50),
  total: integer, totalPages: integer, asOf: timestamp,
})
const pageMatches = (data: Page<unknown>, requested: PageQuery) =>
  data.page === requested.page && data.pageSize === requested.pageSize && data.items.length <= data.pageSize && data.items.length <= data.total
const candidatePage = page(candidate)
const taskPage = page(task).extend({ statusCounts, providerCounts })

export const httpDashboard = {
  overview: (range: OverviewRange | undefined, signal: AbortSignal) => json(url('/overview', { range }), overview, { signal }),
  candidates: (query: PageQuery, signal: AbortSignal) =>
    json(url('/candidates', { ...query }), candidatePage.refine((data) => pageMatches(data, query)), { signal }),
  candidate: (id: string, applicationId: string | null, signal: AbortSignal) =>
    json(url(`/candidates/${resource(id)}`, { applicationId: applicationId ?? undefined }), profile.refine((data) => data.candidate.id === id), { signal }),
  tasks: (query: TaskQuery, signal: AbortSignal) =>
    json(url('/ai-tasks', { ...query }), taskPage.refine((data) => pageMatches(data, query)), { signal }),
  task: (id: string, signal: AbortSignal) => json(`/ai-tasks/${resource(id)}`, task.refine((data) => data.id === id), { signal }),
  pdfUrl: (id: string, download = false) => `${root}/resumes/${resource(id)}/content${download ? '?disposition=attachment' : ''}`,
}

const session = z.object({ expiresAt: z.number().finite() })
const adminSession = session.extend({ csrfToken: z.string().regex(/^[0-9a-f]{64}$/), email: z.email() })
const sessionUrl = googleMode ? '/session' : '/demo-session'
const sessionSchema = googleMode ? adminSession : session
export type ConnectedSession = z.infer<typeof session> & Partial<z.infer<typeof adminSession>>
export const httpSession = {
  read: (signal: AbortSignal) => json(sessionUrl, sessionSchema, { signal }, false),
  start: (input: { email: string; password: string; remember: boolean }, signal: AbortSignal) =>
    json(sessionUrl, sessionSchema, { method: 'POST', body: JSON.stringify(input), signal }, false),
  end: (csrfToken?: string) => json(sessionUrl, z.undefined(), {
    method: 'DELETE', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {},
  }, false),
}
