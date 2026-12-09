import { once } from 'node:events'
import type { Server } from 'node:http'
import { resolve } from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './app'
import { actions, AppsScriptClient } from './google/apps-script'
import { googleRepository } from './google/repository'
import { googleDrive } from './google/drive'
import { mockProviders } from './mock'
import type { AuditSink, GatewaySecurity } from './security'
import { loadConfig } from './config'
import { demoCredentials } from '../src/features/login/demo-auth'

const serverSession: GatewaySecurity = {
  mode: 'server-session',
  authenticate: async () => ({ id: 'synthetic-admin', role: 'admin', origin: 'server-session' }),
  authorize: async () => true,
}
const mocks = mockProviders(resolve('src/data/resumes'))
const pagination = { page: 1, limit: 10, total: 1, total_pages: 1 }
const deployed = new URL('https://script.google.com/macros/s/synthetic/exec')
const privateFileId = 'private-synthetic-drive-id'
const log = vi.fn()
const date = '2026-12-09T12:00:00Z'
const person = { candidate_id: 'candidate-1', full_name: 'Synthetic candidate', email: 'fixture@example.test', city: '' }
const resume = { resume_id: 'resume-1', file_name: 'synthetic.pdf', analysis_status: 'COMPLETED', provider: 'GEMINI' }
const application = {
  application_id: 'application-1', candidate_id: 'candidate-1', submitted_at: date, status: 'RECEIVED', resume,
  parsed_data: { job_title: 'Inspector', email: 'extraction@example.test', education: [{ degree: 'BSc', graduation_year: '2014' }], languages: ['Arabic'] },
}
const task = { task_id: 'task-1', resume_id: 'resume-1', candidate_id: 'candidate-1', application_id: 'application-1', attempts: 2, last_error_code: 'untrusted diagnostics' }
const bytes = Buffer.from('%PDF-synthetic-file')
const appsData = {
  [actions.overview]: { total_candidates: 1, new_applications: 2 },
  [actions.candidates]: { items: [person], pagination },
  [actions.candidate]: { candidate: person, applications: [application], latest_application: application, total_applications: 1 },
  [actions.tasks]: { items: [task], pagination },
  [actions.task]: task,
  [actions.resume]: {
    resume_id: 'resume-1', candidate_id: 'candidate-1', drive_file_id: privateFileId,
    file_name: 'سيرة\r\n/خاصة.pdf', mime_type: 'application/pdf', file_size: bytes.length, page_count: 1, uploaded_at: date,
  },
}

function setupAppsScript() {
  return vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { action: keyof typeof appsData }
    return Response.json({ success: true, data: appsData[body.action] })
  })
}

function setupDrive() {
  return vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
    const value = new Headers(init?.headers).get('Range')
    if (value === 'bytes=0-3') return new Response(bytes.subarray(0, 4), {
      status: 206, headers: { 'Content-Type': 'application/pdf', 'Content-Range': `bytes 0-3/${bytes.length}` },
    })
    return new Response(bytes, { headers: { 'Content-Type': 'application/pdf' } })
  })
}

function google(request = setupAppsScript(), download = setupDrive()) {
  return {
    repository: googleRepository(new AppsScriptClient(deployed, 'synthetic-service-secret', request)),
    storage: googleDrive(async () => 'synthetic-drive-token', download),
    distDirectory: resolve('dist'), diagnostic: log,
  }
}

let server: Server | undefined
async function start(app: ReturnType<typeof createApp>) {
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Test HTTP server has no address')
  return (path: string, options?: RequestInit) => fetch(`http://127.0.0.1:${address.port}${path}`, options)
}

afterEach(async () => {
  const current = server
  server = undefined
  if (current) await new Promise<void>((resolve) => current.close(() => resolve()))
  log.mockClear()
})

describe('dashboard HTTP gateway', () => {
  it('issues an HttpOnly synthetic session, isolates values and revokes on sign-out', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'foodcom-test-'))
    try {
      writeFileSync(join(directory, 'index.html'), '<meta name="foodcom-dashboard-mode" content="local" />')
      expect(() => loadConfig({ DASHBOARD_DATA_SOURCE: 'google', DASHBOARD_SYNTHETIC_API: 'on' })).toThrow('requires the mock')
      expect(() => createApp({ ...google(), security: serverSession, syntheticApi: { production: false } })).toThrow('requires the mock')
      const request = await start(createApp({ ...mocks, distDirectory: directory, syntheticApi: { production: false } }))
      expect(await (await request('/candidates/candidate-2')).text()).toContain('content="synthetic-api"')
      const forged = await request('/api/dashboard/candidates', { headers: { Cookie: 'foodcom.synthetic_api=' + 'a'.repeat(64) } })
      expect(forged.status).toBe(401)
      const requestBody = JSON.stringify({ ...demoCredentials, remember: false })
      const sessionPath = '/api/dashboard/demo-session'
      expect((await request(sessionPath, { method: 'POST', headers: {
        'Content-Type': 'application/json', Origin: 'https://example.test',
      }, body: requestBody })).status).toBe(403)
      const origin = `http://127.0.0.1:${(server?.address() as { port: number }).port}`
      const session = await request(sessionPath, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: requestBody })
      expect(session.status).toBe(201)
      const header = session.headers.get('set-cookie') ?? ''
      expect(header).toMatch(/HttpOnly/)
      expect(header).toMatch(/SameSite=Strict/)
      const cookie = header.split(';')[0]!
      const headers = { Cookie: cookie }
      expect((await request(sessionPath, { headers })).status).toBe(200)
      expect((await request('/api/dashboard/candidates?q=Nadia', { headers })).status).toBe(200)
      const pdf = await request('/api/dashboard/resumes/resume-2-1/content', { headers: { ...headers, Range: 'bytes=0-3' } })
      expect(pdf.status).toBe(206)
      expect(await pdf.text()).toBe('%PDF')
      expect((await request(sessionPath, { method: 'DELETE', headers: { ...headers, Origin: origin } })).status).toBe(204)
      expect((await request('/api/dashboard/candidates', { headers })).status).toBe(401)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
  it('keeps health local, denies demo headers and cookies, and isolates unknown API routes', async () => {
    const request = await start(createApp({ ...mocks, distDirectory: resolve('dist') }))
    expect(await (await request('/health')).json()).toEqual({ status: 'ok' })
    const denied = await request('/api/dashboard/candidates', { headers: {
      'X-User-Role': 'admin', 'X-User-ID': 'spoofed', Cookie: 'foodcom.demoSession=synthetic',
    } })
    expect(denied.status).toBe(401)
    expect(await denied.json()).toMatchObject({ error: { code: 'UNAUTHENTICATED' } })
    const unknown = await request('/api/dashboard/not-implemented', { headers: { Accept: 'text/html' } })
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })
  })

  it('rejects synthetic auth in Google mode even if an auth adapter labels itself server-session', async () => {
    const upstream = setupAppsScript()
    const providers = google(upstream)
    expect(() => createApp(providers)).toThrow('server-side authentication')
    expect(() => createApp({ ...providers, security: { ...serverSession, mode: 'synthetic' } })).toThrow()
    const request = await start(createApp({ ...providers, security: {
      ...serverSession, authenticate: async () => ({ id: 'synthetic', role: 'admin', origin: 'synthetic' }),
    } }))
    expect((await request('/api/dashboard/candidates')).status).toBe(401)
    expect(upstream).not.toHaveBeenCalled()
  })

  it('maps all read DTOs, preserves provenance, and sends only supported upstream parameters', async () => {
    const upstream = setupAppsScript()
    const request = await start(createApp({ ...google(upstream), security: serverSession }))
    expect(await (await request('/api/dashboard/overview')).json()).toMatchObject({
      schemaVersion: 1, data: { totalCandidates: 1, newApplications: 2, statusCounts: null, activity: null },
    })
    expect(await (await request('/api/dashboard/candidates?page=1&pageSize=10')).json()).toMatchObject({
      data: { items: [{ id: 'candidate-1', city: null, yearsOfExperience: null }], page: 1, pageSize: 10, total: 1, totalPages: 1 },
    })
    const profile = await (await request('/api/dashboard/candidates/candidate-1?applicationId=application-1')).json()
    expect(profile).toMatchObject({ data: {
      candidate: { id: 'candidate-1', submitted: { email: 'fixture@example.test' } },
      selectedApplicationId: 'application-1', applications: [{ id: 'application-1', resume: { id: 'resume-1', status: 'completed' } }],
      extraction: { resumeId: 'resume-1', currentTitle: 'Inspector', yearsOfExperience: null,
        education: [{ qualification: 'BSc', completionYear: 2014 }], languages: [{ name: 'Arabic', proficiency: null }] },
    } })
    expect(JSON.stringify(profile)).not.toContain('extraction@example.test')
    expect(await (await request('/api/dashboard/ai-tasks')).json()).toMatchObject({ data: { items: [{ id: 'task-1' }], providerCounts: null } })
    expect(await (await request('/api/dashboard/ai-tasks/task-1')).json()).toMatchObject({
      data: { id: 'task-1', resumeId: 'resume-1', lastErrorCode: 'UNKNOWN_PROCESSING_ISSUE', retryAt: null },
    })
    const sent = upstream.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
    expect(sent.map(({ action, params }) => ({ action, params }))).toEqual([
      { action: actions.overview, params: {} },
      { action: actions.candidates, params: { page: 1, limit: 10 } },
      { action: actions.candidate, params: { candidate_id: 'candidate-1' } },
      { action: actions.tasks, params: { page: 1, limit: 10 } },
      { action: actions.task, params: { task_id: 'task-1' } },
    ])
  })

  it('rejects invalid, unsupported, and client-supplied upstream parameters', async () => {
    const upstream = setupAppsScript()
    const request = await start(createApp({ ...google(upstream), security: serverSession }))
    for (const path of ['/candidates?page=0', '/candidates?pageSize=999', '/candidates?page=1&page=2',
      '/candidates/%2fsecret', '/candidates?action=dashboard_health', '/overview?api_secret=attacker']) {
      expect((await request(`/api/dashboard${path}`)).status).toBe(400)
    }
    for (const path of ['/candidates?q=sample', '/overview?range=7', '/ai-tasks?status=failed']) {
      const response = await request(`/api/dashboard${path}`)
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: { code: 'UNSUPPORTED_QUERY' } })
    }
    expect(upstream).not.toHaveBeenCalled()
  })

  it('handles missing records and malformed or rejected upstream responses without leaking diagnostics', async () => {
    const stringMarker = 'secret-response-marker'
    const upstream = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ success: false, code: 'CANDIDATE_NOT_FOUND' }))
      .mockResolvedValueOnce(new Response(`invalid JSON ${stringMarker}`, { headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(Response.json({ success: false, code: stringMarker }))
      .mockResolvedValueOnce(new Response(stringMarker, { status: 403 }))
    const request = await start(createApp({ ...google(upstream), security: serverSession }))
    expect((await request('/api/dashboard/candidates/unknown')).status).toBe(404)
    for (const code of ['INVALID_UPSTREAM_RESPONSE', 'UPSTREAM_REJECTED', 'UPSTREAM_REJECTED']) {
      const response = await request('/api/dashboard/overview')
      expect(response.status).toBe(502)
      const body = await response.text()
      expect(body).toContain(code)
      expect(body).not.toContain(stringMarker)
    }
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret-response-marker|synthetic-service-secret/)
  })

  it('requires resource authorization before opening Drive and rejects a scoped overview', async () => {
    const drive = setupDrive()
    const request = await start(createApp({ ...google(setupAppsScript(), drive), security: {
      ...serverSession, authorize: async (_principal, resource) => resource.kind === 'candidate' && resource.id === 'candidate-1',
    } }))
    expect((await request('/api/dashboard/overview')).status).toBe(403)
    expect((await request('/api/dashboard/candidates/candidate-2')).status).toBe(404)
    expect((await request('/api/dashboard/resumes/resume-1/content')).status).toBe(404)
    expect(drive).not.toHaveBeenCalled()
  })

  it('streams bounded full and partial PDFs with private headers and audits the access', async () => {
    const drive = setupDrive()
    const record = vi.fn<AuditSink['record']>()
    const request = await start(createApp({ ...google(setupAppsScript(), drive), security: serverSession, audit: { record } }))
    const path = '/api/dashboard/resumes/resume-1/content'
    const full = await request(path)
    expect(full.status).toBe(200)
    expect(full.headers.get('content-type')).toBe('application/pdf')
    expect(full.headers.get('cache-control')).toBe('private, no-store')
    expect(full.headers.get('content-disposition')).toMatch(/^inline; filename="[^/\r\n]+"; filename\*=UTF-8''/)
    expect(JSON.stringify([...full.headers])).not.toMatch(/private-synthetic-drive-id|synthetic-drive-token/)
    expect(Buffer.from(await full.arrayBuffer())).toEqual(bytes)
    const partial = await request(`${path}?disposition=attachment`, { headers: { Range: 'bytes=0-3' } })
    expect(partial.status).toBe(206)
    expect(partial.headers.get('content-range')).toBe(`bytes 0-3/${bytes.length}`)
    expect(partial.headers.get('content-disposition')).toMatch(/^attachment; filename="[^/\r\n]+"; filename\*=UTF-8''/)
    expect(await partial.text()).toBe('%PDF')
    const noRange = await request(path, { headers: { Range: 'bytes=0-1,3-5' } })
    expect(noRange.status).toBe(416)
    expect(noRange.headers.get('content-range')).toBe(`bytes */${bytes.length}`)
    expect(drive).toHaveBeenCalledTimes(2)
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'synthetic-admin', action: 'resume.read', status: 206 }))
  })

  it('rejects a mismatched Drive partial response before sending PDF headers', async () => {
    const drive = vi.fn<typeof fetch>().mockResolvedValue(new Response(bytes, { headers: { 'Content-Type': 'application/pdf' } }))
    const request = await start(createApp({ ...google(setupAppsScript(), drive), security: serverSession }))
    const response = await request('/api/dashboard/resumes/resume-1/content', { headers: { Range: 'bytes=0-3' } })
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({ error: { code: 'INVALID_PDF_RESPONSE' } })
  })

  it('supports synthetic search and pagination without a Google client', async () => {
    const request = await start(createApp({
      ...mocks, distDirectory: resolve('dist'), security: {
        ...serverSession, mode: 'synthetic', authenticate: async () => ({ id: 'fixture', role: 'hr', origin: 'synthetic' }),
      },
    }))
    const response = await request('/api/dashboard/candidates?q=Nadia&pageSize=25')
    expect(await response.json()).toMatchObject({ data: { items: [{ name: 'Nadia Karim' }], total: 1, pageSize: 25 } })
  })
})
