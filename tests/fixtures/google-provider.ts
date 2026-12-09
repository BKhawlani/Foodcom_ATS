import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { actions, AppsScriptClient } from '../../server/google/apps-script'
import { googleDrive } from '../../server/google/drive'
import { googleRepository } from '../../server/google/repository'
import { parseRange } from '../../server/storage'

export const adminFixture = { email: 'admin@example.test', password: 'synthetic-workspace-password' }
const candidate_id = 'candidate-1'
const application_id = 'application-1'
const resume_id = 'resume-1-1'
const task_id = 'task-1'
const timestamp = '2026-12-09T12:00:00Z'
const person = { candidate_id, full_name: 'Synthetic applicant', email: 'fixture@example.test' }
const resume = { resume_id, file_name: 'synthetic-resume.pdf', status: 'completed', content_available: true }
const application = { application_id, candidate_id, submitted_at: timestamp, resume, parsed_data: { current_title: 'Inspector' } }
const task = { task_id, candidate_id, candidate_name: person.full_name, application_id, resume_id, status: 'failed', attempts: 2 }
const pagination = { page: 1, limit: 10, total: 1, total_pages: 1 }
const target = 'https://script.google.com/macros/s/synthetic-admin-fixture/exec'
const fileId = 'synthetic_private_file'

export function googleFixture() {
  const pdf = readFileSync(resolve('src/data/resumes/resume-1-1.pdf'))
  const observed = { appsScript: [] as { action: string; params: unknown }[], drive: [] as (string | null)[] }
  const appsScript: typeof fetch = async (url, init) => {
    if (url !== target || init?.method !== 'POST') throw new Error('Unexpected fixture request')
    const body = JSON.parse(String(init.body)) as { action: string; params: Record<string, unknown> }
    observed.appsScript.push({ action: body.action, params: body.params })
    const reply = (data: object) => Response.json({ success: true, data })
    switch (body.action) {
      case actions.health: return Response.json({ success: true, service: 'fixture', version: '1', status: 'ok', timestamp })
      case actions.overview: return reply({ total_candidates: 1, new_applications: 1, status_counts: { failed: 1 } })
      case actions.candidates: return reply({ items: [person], pagination })
      case actions.candidate: return reply({ candidate: person, applications: [application], total_applications: 1, latest_application: application })
      case actions.tasks: return reply({ items: [task], pagination, status_counts: { failed: 1 } })
      case actions.task: return reply(task)
      case actions.resume: return reply({
        resume_id, candidate_id, drive_file_id: fileId, file_name: resume.file_name,
        mime_type: 'application/pdf', file_size: pdf.length, page_count: 2, uploaded_at: timestamp,
      })
      default: throw new Error('Unexpected fixture action')
    }
  }
  const drive: typeof fetch = async (url, init) => {
    const headers = new Headers(init?.headers)
    if (url !== `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media&supportsAllDrives=true` ||
        headers.get('authorization') !== 'Bearer synthetic-token') throw new Error('Unexpected fixture storage request')
    const requested = headers.get('range')
    observed.drive.push(requested)
    const range = parseRange(requested ?? undefined, pdf.length)
    return new Response(new Uint8Array(range ? pdf.subarray(range.start, range.end + 1) : pdf), {
      status: range ? 206 : 200,
      headers: {
        'Content-Type': 'application/pdf',
        ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${pdf.length}` } : {}),
      },
    })
  }
  const client = new AppsScriptClient(new URL(target), 'synthetic-service-secret', appsScript)
  return {
    repository: googleRepository(client), storage: googleDrive(async () => 'synthetic-token', drive),
    probeAppsScript: (signal: AbortSignal) => client.health(signal), observed, pdf,
  }
}
