import { z } from 'zod'
import type { ExtractedResume } from '../../src/domain/recruitment'
import { invalidUpstream } from '../errors'
import type { ApplicationSummary, CandidateDetail, CandidateIdentity, CandidateRow, Locale, Overview, Page, ResolvedResume, TaskDetail } from '../repository'

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
const text = z.string().max(32_000).transform((value) => value.trim() ? value : null).nullish().transform((value) => value ?? null)
const blankToNull = (value: unknown) => typeof value === 'string' && !value.trim() ? null : value
const optionalId = z.preprocess(blankToNull, id.nullish()).transform((value) => value ?? null)
const instant = z.preprocess(blankToNull, z.iso.datetime({ offset: true }).nullish()).transform((value) => value ?? null)
const integer = z.int().min(0)
const count = z.preprocess(blankToNull, integer.nullish()).transform((value) => value ?? null)
const numeric = z.preprocess(blankToNull, z.number().finite().min(0).nullish()).transform((value) => value ?? null)
const locale = text.transform((value): Locale | null => value === 'ar' || value === 'en' ? value : null)
const provider = text.transform((value) => {
  const code = value?.trim().toLowerCase()
  return code === 'gemini' || code === 'nvidia' ? code : null
})
const status = text.transform((value) => {
  const code = value?.trim().toLowerCase()
  return code === 'pending' || code === 'processing' || code === 'completed' || code === 'failed' || code === 'retrying' ? code : null
})
const nullableList = <T extends z.ZodType>(schema: T) => z.array(schema).nullish().transform((value) => value ?? null)
const textList = nullableList(z.string().max(2000))

const submittedFields = {
  full_name: text, name: text, email: text, phone: text, city: text, country: text, nationality: text,
}
const candidateBase = z.object({
  candidate_id: optionalId, id: optionalId, language: locale, ...submittedFields,
  submitted: z.object(submittedFields).nullish(),
})

function identity(data: z.infer<typeof candidateBase>): CandidateIdentity {
  const candidateId = data.candidate_id ?? data.id
  const source = data.submitted ?? data
  const name = source.full_name ?? source.name
  if (!candidateId || !name || (data.candidate_id && data.id && data.candidate_id !== data.id)) throw invalidUpstream()
  return {
    id: candidateId, language: data.language,
    submitted: { name, email: source.email, phone: source.phone, city: source.city, country: source.country, nationality: source.nationality },
  }
}

export const candidateRow = candidateBase.extend({
  current_title: text, preferred_field: text, years_of_experience: numeric, education: text, specialization: text, skills: textList,
  application_count: count, total_applications: count, latest_application_id: optionalId, resume_id: optionalId, applied_at: instant, analysis_status: status,
}).transform((data): CandidateRow => {
  const person = identity(data)
  return {
    id: person.id, language: person.language, ...person.submitted, currentTitle: data.current_title, preferredField: data.preferred_field,
    yearsOfExperience: data.years_of_experience, education: data.education, specialization: data.specialization, skills: data.skills,
    applicationCount: data.application_count ?? data.total_applications, latestApplicationId: data.latest_application_id,
    resumeId: data.resume_id, appliedAt: data.applied_at, analysisStatus: data.analysis_status,
  }
})

const parsedData = z.object({
  resume_id: optionalId, language: locale, current_title: text, job_title: text, years_of_experience: numeric, summary: text, professional_summary_ar: text,
  work_experience: nullableList(z.object({
    job_title: text, company: text, start_date: text, end_date: text, responsibilities: z.union([z.string(), z.array(z.string())]).nullish(),
  })),
  education: nullableList(z.object({
    degree: text, level: z.enum(['secondary', 'diploma', 'bachelor', 'master', 'doctorate']).nullish(),
    major: text, institution: text, graduation_year: z.union([integer, z.string()]).nullish(),
  })),
  skills: nullableList(z.union([z.string(), z.object({ name: z.string() })])),
  certifications: nullableList(z.union([z.string(), z.object({ name: z.string(), issuer: text, issued_on: text })])),
  languages: nullableList(z.union([z.string(), z.object({ name: z.string(), proficiency: text })])),
})

export function extraction(data: z.infer<typeof parsedData>): ExtractedResume {
  return {
    currentTitle: data.current_title ?? data.job_title, yearsOfExperience: data.years_of_experience,
    summary: data.summary ?? data.professional_summary_ar,
    experience: data.work_experience?.flatMap((entry) => entry.job_title ? [{
      title: entry.job_title, employer: entry.company, start: entry.start_date, end: entry.end_date,
      description: Array.isArray(entry.responsibilities) ? entry.responsibilities.join('\n') || null : entry.responsibilities ?? null,
    }] : []) ?? null,
    education: data.education?.flatMap((entry) => entry.degree ? [{
      qualification: entry.degree, level: entry.level ?? undefined, specialization: entry.major, institution: entry.institution,
      completionYear: /^\d{4}$/.test(String(entry.graduation_year)) ? Number(entry.graduation_year) : null,
    }] : []) ?? null,
    skills: data.skills?.map((entry) => ({ name: typeof entry === 'string' ? entry : entry.name })).filter(({ name }) => name.trim()) ?? null,
    certifications: data.certifications?.map((entry) => typeof entry === 'string'
      ? { name: entry, issuer: null, issuedOn: null } : { name: entry.name, issuer: entry.issuer, issuedOn: entry.issued_on }).filter(({ name }) => name.trim()) ?? null,
    languages: data.languages?.map((entry) => typeof entry === 'string' ? { name: entry, proficiency: null } : entry).filter(({ name }) => name.trim()) ?? null,
  }
}

const resume = z.object({
  resume_id: id, file_name: text, language: locale, status, analysis_status: status, provider, analyzed_at: instant,
  content_available: z.boolean().nullish(), parsed_data: parsedData.nullish(),
})
const application = z.object({
  application_id: id, candidate_id: optionalId, submitted_at: instant, preferred_field: text, status: text,
  resume: resume.nullish(), parsed_data: parsedData.nullish(),
})

export const profile = z.object({
  candidate: candidateBase, total_applications: integer, latest_application: application.nullable(), applications: z.array(application),
})

export function mapProfile(data: z.infer<typeof profile>, id: string, applicationId: string | undefined): CandidateDetail {
  const person = identity(data.candidate)
  if (person.id !== id) throw invalidUpstream()
  const entries = new Map<string, z.infer<typeof application>>()
  for (const item of [...data.applications, ...(data.latest_application ? [data.latest_application] : [])]) {
    if (item.candidate_id && item.candidate_id !== id) throw invalidUpstream()
    const existing = entries.get(item.application_id)
    if (!existing) {
      entries.set(item.application_id, item)
      continue
    }
    if (item.resume && existing.resume && item.resume.resume_id !== existing.resume.resume_id) throw invalidUpstream()
    entries.set(item.application_id, {
      ...existing,
      submitted_at: existing.submitted_at ?? item.submitted_at,
      preferred_field: existing.preferred_field ?? item.preferred_field,
      status: existing.status ?? item.status,
      resume: existing.resume && item.resume
        ? { ...existing.resume, parsed_data: existing.resume.parsed_data ?? item.resume.parsed_data }
        : existing.resume ?? item.resume,
      parsed_data: existing.parsed_data ?? item.parsed_data,
    })
  }
  const selected = (applicationId ? entries.get(applicationId) : undefined) ??
    (data.latest_application ? entries.get(data.latest_application.application_id) : undefined)
  const picked = selected?.resume
  const parsed = selected?.parsed_data ?? picked?.parsed_data
  if (parsed?.resume_id && picked && parsed.resume_id !== picked.resume_id) throw invalidUpstream()
  const applications = [...entries.values()].map((entry): ApplicationSummary => {
    const code = entry.status?.toLowerCase()
    return {
      id: entry.application_id, candidateId: id, submittedAt: entry.submitted_at, preferredField: entry.preferred_field,
      status: code === 'received' || code === 'closed' ? code : code === 'under_review' || code === 'underreview' ? 'underReview' : null,
      resume: entry.resume ? {
        id: entry.resume.resume_id, fileName: entry.resume.file_name, language: entry.resume.language,
        status: entry.resume.analysis_status ?? entry.resume.status, provider: entry.resume.provider,
        analyzedAt: entry.resume.analyzed_at, contentAvailable: entry.resume.content_available ?? null,
      } : null,
    }
  })
  return {
    candidate: person, totalApplications: data.total_applications, applications,
    latestApplicationId: data.latest_application?.application_id ?? null,
    selectedApplicationId: selected?.application_id ?? null, analysis: null, navigation: null,
    extraction: parsed && picked ? { ...extraction(parsed), resumeId: picked.resume_id, language: parsed.language ?? picked.language } : null,
  }
}

const safeIssues = new Set(['PROVIDER_TIMEOUT', 'DOCUMENT_UNREADABLE', 'UNKNOWN_PROCESSING_ISSUE'])
export const task = z.object({
  task_id: optionalId, id: optionalId, resume_id: optionalId, candidate_id: optionalId, candidate_name: text, candidate_language: locale, application_id: optionalId,
  status, provider, model: text, attempts: count, queued_at: instant, started_at: instant, finished_at: instant, retry_at: instant, last_error_code: text,
}).transform((data): TaskDetail => {
  const taskId = data.task_id ?? data.id
  if (!taskId || (data.task_id && data.id && data.task_id !== data.id)) throw invalidUpstream()
  return {
    id: taskId, resumeId: data.resume_id, candidateId: data.candidate_id, candidateName: data.candidate_name,
    candidateLanguage: data.candidate_language, applicationId: data.application_id, status: data.status, provider: data.provider,
    attempts: data.attempts, queuedAt: data.queued_at, startedAt: data.started_at, finishedAt: data.finished_at, retryAt: data.retry_at,
    model: data.model, lastErrorCode: data.last_error_code
      ? safeIssues.has(data.last_error_code) ? data.last_error_code : 'UNKNOWN_PROCESSING_ISSUE' : null,
  }
})

const statusCounts = z.object({ pending: count, processing: count, completed: count, retrying: count, failed: count }).nullish().transform((value) => value ?? null)
const providerCounts = z.object({ gemini: count, nvidia: count, unassigned: count }).nullish().transform((value) => value ?? null)

export function pageSchema<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item).max(50), as_of: instant,
    pagination: z.object({ page: z.int().positive(), limit: z.int().positive().max(50), total: integer, total_pages: integer }),
  })
}

export function mapPage<T>(data: {
  items: T[]; as_of: string | null; pagination: { page: number; limit: number; total: number; total_pages: number }
}): Page<T> {
  const { page, limit, total, total_pages } = data.pagination
  if (data.items.length > limit || data.items.length > total) throw invalidUpstream()
  return { items: data.items, page, pageSize: limit, total, totalPages: total_pages, asOf: data.as_of }
}

export const taskPage = pageSchema(task).extend({ status_counts: statusCounts, provider_counts: providerCounts })
export const overview = z.object({
  as_of: instant, reporting_time_zone: text, range: z.enum(['7', '30', '90', 'all']).nullish(),
  bucket_days: count, total_candidates: count, new_applications: count, analyzed_resumes: count, awaiting_resumes: count,
  activity: nullableList(z.object({ date: z.iso.date(), count: integer })),
  fields: nullableList(z.object({ field: z.string(), count: integer })), status_counts: statusCounts,
  recent: nullableList(z.object({
    candidate_id: id, candidate_name: z.string().min(1), candidate_language: locale, application_id: id,
    submitted_at: z.iso.datetime({ offset: true }), preferred_field: text, current_title: text,
    resume_id: optionalId, resume_language: locale, analysis_status: status,
  })),
}).transform((data): Overview => ({
  asOf: data.as_of, reportingTimeZone: data.reporting_time_zone, range: data.range ?? null, bucketDays: data.bucket_days,
  totalCandidates: data.total_candidates, newApplications: data.new_applications, analyzedResumes: data.analyzed_resumes,
  awaitingResumes: data.awaiting_resumes, activity: data.activity, fields: data.fields, statusCounts: data.status_counts,
  recent: data.recent?.map((item) => ({
    candidateId: item.candidate_id, candidateName: item.candidate_name, candidateLanguage: item.candidate_language,
    applicationId: item.application_id, submittedAt: item.submitted_at, preferredField: item.preferred_field,
    currentTitle: item.current_title, resumeId: item.resume_id, resumeLanguage: item.resume_language, analysisStatus: item.analysis_status,
  })) ?? null,
}))

export const resumeResolution = z.object({
  resume_id: id, candidate_id: id, drive_file_id: id, file_name: z.string().min(1).max(255),
  mime_type: z.literal('application/pdf'), file_size: z.int().positive(), page_count: count, uploaded_at: instant,
}).transform((data): ResolvedResume => ({
  id: data.resume_id, candidateId: data.candidate_id, storageKey: data.drive_file_id, fileName: data.file_name,
  mimeType: data.mime_type, fileSize: data.file_size, pageCount: data.page_count, uploadedAt: data.uploaded_at,
}))
