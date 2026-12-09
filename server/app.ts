import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, extname } from 'node:path'
import express from 'express'
import type { ErrorRequestHandler } from 'express'
import type { loadConfig } from './config'
import { ApiError } from './errors'
import { syntheticSessions } from './demo-session'
import { adminSessions } from './admin-session'
import type { AdminConfiguration } from './admin-session'
import { AppsScriptClient } from './google/apps-script'
import { googleCredentials, googleDrive } from './google/drive'
import { googleRepository } from './google/repository'
import { mockProviders } from './mock'
import type { DashboardRepository } from './repository'
import { dashboardRoutes } from './routes'
import { denyByDefault, requireServerSecurity } from './security'
import type { AuditSink, GatewaySecurity } from './security'
import type { ResumeStorage } from './storage'

interface Dependencies {
  repository: DashboardRepository
  storage: ResumeStorage
  security?: GatewaySecurity
  audit?: AuditSink
  diagnostic?: (event: { requestId: string; code: string }) => void
  distDirectory: string
  syntheticApi?: { production: boolean }
  admin?: AdminConfiguration
  probeAppsScript?: (signal: AbortSignal) => Promise<unknown>
}

export function createApp({ repository, storage, security = denyByDefault, audit, distDirectory, syntheticApi, admin, probeAppsScript,
  diagnostic = (event) => console.warn(JSON.stringify(event)),
}: Dependencies) {
  if (syntheticApi && repository.dataClass !== 'synthetic') throw new Error('Synthetic API mode requires the mock data source')
  if (admin && (repository.dataClass !== 'protected' || syntheticApi)) throw new Error('Administrator mode requires the protected data source')
  const adminSession = admin ? adminSessions(admin) : null
  requireServerSecurity(repository.dataClass, adminSession?.security ?? security)
  const demo = syntheticApi ? syntheticSessions(syntheticApi.production) : null
  const localMarker = '<meta name="foodcom-dashboard-mode" content="local" />'
  const html = demo || admin ? readFileSync(join(distDirectory, 'index.html'), 'utf8') : null
  if (html !== null && !html.includes(localMarker)) throw new Error('API mode requires a current dashboard build')
  const connectedHtml = html?.replace(localMarker, `<meta name="foodcom-dashboard-mode" content="${admin ? 'google' : 'synthetic-api'}" />`) ?? null
  const app = express()
  app.disable('x-powered-by')
  app.set('query parser', 'simple')
  app.use((_request, response, next) => {
    response.set({
      'X-Request-ID': randomUUID(),
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    })
    if (admin?.production) response.set('Strict-Transport-Security', 'max-age=31536000')
    next()
  })
  app.get('/health', (_request, response) => {
    response.set('Cache-Control', 'no-store').json({ status: 'ok' })
  })

  if (demo) app.use('/api/dashboard/demo-session', demo.router)
  if (adminSession) app.use('/api/dashboard/session', adminSession.router)
  app.use('/api/dashboard', dashboardRoutes({
    repository, storage, security: adminSession?.security ?? demo?.security ?? security, audit, diagnostic, probeAppsScript,
  }))
  app.use('/api', (_request, _response, next) => next(new ApiError(404, 'NOT_FOUND')))

  app.use('/assets', express.static(join(distDirectory, 'assets'), { immutable: true, maxAge: '1y', redirect: false }))
  app.use('/assets', (_request, response) => { response.sendStatus(404) })
  if (connectedHtml) app.get('/index.html', (_request, response) => {
    response.set('Cache-Control', 'no-store').type('html').send(connectedHtml)
  })
  app.use(express.static(distDirectory, { index: false, redirect: false }))
  app.get(/.*/, (request, response, next) => {
    if (extname(request.path) || !request.accepts('html')) { response.sendStatus(404); return }
    if (connectedHtml) { response.set('Cache-Control', 'no-store').type('html').send(connectedHtml); return }
    response.sendFile(join(distDirectory, 'index.html'), { cacheControl: false }, (error) => {
      if (error) next(error)
    })
  })
  app.use((_request, response) => { response.sendStatus(404) })

  const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
    if (response.destroyed) return
    if (response.headersSent) { response.destroy(); return }
    const requestId = String(response.getHeader('X-Request-ID'))
    const status = error && typeof error === 'object' && 'status' in error ? error.status : null
    const result = error instanceof ApiError ? error : status === 413 ? new ApiError(413, 'REQUEST_TOO_LARGE')
      : error instanceof URIError || status === 400 ? new ApiError(400, 'INVALID_REQUEST') : new ApiError(500, 'INTERNAL_ERROR')
    if (result.status >= 500) diagnostic({ requestId, code: result.code })
    response.set('Cache-Control', 'private, no-store').status(result.status).json({
      schemaVersion: 1, error: { code: result.code, requestId },
    })
  }
  app.use(errorHandler)
  return app
}

export function createConfiguredApp(config: ReturnType<typeof loadConfig>, options: {
  distDirectory: string; syntheticAssetDirectory: string; security?: GatewaySecurity
  audit?: AuditSink; diagnostic?: Dependencies['diagnostic']
}) {
  if (config.source === 'google') {
    const client = new AppsScriptClient(config.url, config.secret)
    return createApp({
      repository: googleRepository(client), storage: googleDrive(googleCredentials(config.driveIdentity)),
      admin: config.admin, probeAppsScript: (signal) => client.health(signal),
      distDirectory: options.distDirectory, audit: options.audit, diagnostic: options.diagnostic,
    })
  }
  return createApp({
    ...mockProviders(options.syntheticAssetDirectory), security: options.security,
    distDirectory: options.distDirectory, audit: options.audit, diagnostic: options.diagnostic,
    syntheticApi: config.syntheticApi ? { production: config.production } : undefined,
  })
}
