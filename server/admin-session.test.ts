import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { Server } from 'node:http'
import { adminFixture, googleFixture } from '../tests/fixtures/google-provider'
import { createApp } from './app'
import { hashPassword } from './password.mjs'
import { loadConfig } from './config'

let passwordHash: string
let server: Server | undefined
let directory: string | undefined
const origin = 'https://dashboard.example.test'
const admin = () => ({ email: adminFixture.email, passwordHash, origin,
  sessionSecret: 'ab'.repeat(32), production: true })

beforeAll(async () => { passwordHash = await hashPassword(adminFixture.password) })
afterEach(async () => {
  vi.restoreAllMocks()
  if (server) {
    const active = server
    server = undefined
    await new Promise<void>((resolve) => active.close(() => resolve()))
  }
  if (directory) { rmSync(directory, { force: true, recursive: true }); directory = undefined }
})

async function setup() {
  directory = mkdtempSync(join(tmpdir(), 'foodcom-admin-'))
  writeFileSync(join(directory, 'index.html'), '<meta name="foodcom-dashboard-mode" content="local" />')
  const fixture = googleFixture()
  server = createApp({ ...fixture, admin: admin(), distDirectory: directory }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test address')
  const request = (path: string, options?: RequestInit) => fetch(`http://127.0.0.1:${address.port}${path}`, options)
  const login = (password = adminFixture.password, suppliedOrigin = origin) => request('/api/dashboard/session', {
    method: 'POST', headers: { Origin: suppliedOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: adminFixture.email, password, remember: false }),
  })
  return { request, login, fixture }
}

it('gates all applicant reads, isolates demo auth, verifies real HTTP PDF ranges and revokes the cookie on logout', async () => {
  const { request, login, fixture } = await setup()
  expect(await (await request('/')).text()).toContain('content="google"')
  const paths = ['/overview', '/candidates', '/candidates/candidate-1', '/ai-tasks', '/ai-tasks/task-1',
    '/resumes/resume-1-1/content', '/integration']
  for (const path of paths) {
    expect((await request('/api/dashboard' + path, { headers: {
      Cookie: 'foodcom.synthetic_api=' + 'a'.repeat(64), 'X-User-Role': 'admin',
    } })).status).toBe(401)
  }
  expect((await request('/api/dashboard/demo-session', { method: 'POST' })).status).toBe(404)
  expect(fixture.observed.appsScript).toEqual([])
  expect((await login(adminFixture.password, 'https://cross-origin.example.test')).status).toBe(403)
  expect((await login('wrong')).status).toBe(401)
  const issued = await login()
  expect(issued.status).toBe(201)
  const cookieHeader = issued.headers.get('set-cookie') ?? ''
  expect(cookieHeader).toMatch(/^__Host-foodcom_admin=.*Path=\/; HttpOnly; Secure; SameSite=Strict/)
  const Cookie = cookieHeader.split(';')[0]!
  const body = await issued.json()
  const csrf = body.data.csrfToken as string
  expect(JSON.stringify(body)).not.toContain(Cookie.split('=')[1])
  for (const path of paths.slice(0, 5)) expect((await request('/api/dashboard' + path, { headers: { Cookie } })).status).toBe(200)
  expect(await (await request('/api/dashboard/integration', { headers: { Cookie } })).json()).toEqual({
    schemaVersion: 1, data: { appsScript: 'reachable', drive: 'verified-on-pdf-request' },
  })
  const pdf = '/api/dashboard/resumes/resume-1-1/content'
  const full = await request(pdf, { headers: { Cookie } })
  expect(full.status).toBe(200)
  expect(full.headers.get('cache-control')).toBe('private, no-store')
  expect(full.headers.get('content-type')).toBe('application/pdf')
  expect(Buffer.from(await full.arrayBuffer())).toEqual(fixture.pdf)
  const range = await request(pdf, { headers: { Cookie, Range: 'bytes=0-9' } })
  expect(range.status).toBe(206)
  expect(range.headers.get('content-range')).toBe(`bytes 0-9/${fixture.pdf.length}`)
  expect(Buffer.from(await range.arrayBuffer())).toEqual(fixture.pdf.subarray(0, 10))
  expect((await request(pdf, { headers: { Cookie, Range: 'bytes=999999999-' } })).status).toBe(416)
  expect(fixture.observed.drive).toEqual([null, 'bytes=0-9'])
  const logout = (headers: Record<string, string>) => request('/api/dashboard/session', { method: 'DELETE', headers: { Cookie, Origin: origin, ...headers } })
  expect((await logout({})).status).toBe(403)
  expect((await logout({ 'X-CSRF-Token': csrf, Origin: 'https://cross-origin.example.test' })).status).toBe(403)
  expect((await logout({ 'X-CSRF-Token': csrf })).status).toBe(204)
  expect((await request(pdf, { headers: { Cookie } })).status).toBe(401)
}, 15_000)

it('limits authentication attempts regardless of forwarded address and expires active cookies', async () => {
  const realNow = Date.now
  let shifted = 0
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + shifted)
  const { request, login } = await setup()
  const issued = await login()
  expect(issued.status).toBe(201)
  const Cookie = issued.headers.get('set-cookie')!.split(';')[0]!
  for (let attempt = 0; attempt < 7; attempt++) expect((await login('incorrect')).status).toBe(401)
  const limited = await request('/api/dashboard/session', { method: 'POST', headers: {
    Origin: origin, 'Content-Type': 'application/json', 'X-Forwarded-For': '192.0.2.1',
  }, body: JSON.stringify({ ...adminFixture, remember: false }) })
  expect(limited.status).toBe(429)
  expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
  shifted = 9 * 60 * 60 * 1000
  expect((await request('/api/dashboard/overview', { headers: { Cookie } })).status).toBe(401)
  expect((await login()).status).toBe(201)
}, 20_000)

it('fails configuration before enabling an invalid origin, hash or Drive file', () => {
  const base = { NODE_ENV: 'production', DASHBOARD_DATA_SOURCE: 'google',
    ATS_WEB_APP_URL: 'https://script.google.com/macros/s/synthetic-fixture/exec', DASHBOARD_API_SECRET: 'fixture',
    GOOGLE_APPLICATION_CREDENTIALS: 'missing-test-only.json', SESSION_SECRET: 'ab'.repeat(32),
    DASHBOARD_PUBLIC_ORIGIN: origin, DASHBOARD_ADMIN_EMAIL: adminFixture.email, DASHBOARD_ADMIN_PASSWORD_HASH: passwordHash }
  expect(() => loadConfig({ ...base, DASHBOARD_ADMIN_PASSWORD_HASH: 'invalid' })).toThrow('Invalid dashboard administrator')
  expect(() => loadConfig({ ...base, DASHBOARD_PUBLIC_ORIGIN: 'http://127.0.0.1' })).toThrow('canonical HTTPS origin')
  expect(() => loadConfig(base)).toThrow('Invalid Google Drive service account configuration')
})
