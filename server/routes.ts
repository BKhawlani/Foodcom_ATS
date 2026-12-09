import { Router } from 'express'
import type { Request, Response } from 'express'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import { ApiError } from './errors'
import type { DashboardRepository } from './repository'
import { authenticate, authorize } from './security'
import type { AuditSink, GatewaySecurity, Principal } from './security'
import { disposition, exactBytes, maxPdfBytes, parseRange } from './storage'
import type { ResumeStorage } from './storage'

const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
const rangeQuery = z.strictObject({ range: z.enum(['7', '30', '90', 'all']).optional() })
const pageQuery = z.strictObject({
  page: z.string().regex(/^[1-9]\d{0,4}$/).transform(Number).prefault('1'),
  pageSize: z.enum(['10', '25', '50']).transform((value) => Number(value) as 10 | 25 | 50).prefault('10'),
  q: z.string().trim().min(1).max(200).optional(),
})
const taskPageQuery = pageQuery.extend({
  status: z.enum(['pending', 'processing', 'completed', 'retrying', 'failed']).optional(),
  provider: z.enum(['gemini', 'nvidia', 'unassigned']).optional(),
})
const candidateQuery = z.strictObject({ applicationId: identifier.optional() })
const pdfQuery = z.strictObject({ disposition: z.enum(['inline', 'attachment']).default('inline') })
const emptyQuery = z.strictObject({})

function validated<T>(schema: z.ZodType<T>, value: unknown) {
  const result = schema.safeParse(value)
  if (!result.success) throw new ApiError(400, 'INVALID_REQUEST')
  return result.data
}

interface Context {
  request: Request
  response: Response
  principal: Principal
  signal: AbortSignal
}

export function dashboardRoutes({ repository, storage, security, audit, diagnostic, probeAppsScript }: {
  repository: DashboardRepository
  storage: ResumeStorage
  security: GatewaySecurity
  audit?: AuditSink
  diagnostic: (event: { requestId: string; code: string }) => void
  probeAppsScript?: (signal: AbortSignal) => Promise<unknown>
}) {
  const router = Router()
  router.use((_request, response, next) => {
    response.setHeader('Cache-Control', 'private, no-store')
    next()
  })

  function get(path: string, action: string, handle: (context: Context) => Promise<unknown>) {
    router.get(path, async (request, response) => {
      if (request.method !== 'GET') throw new ApiError(405, 'METHOD_NOT_ALLOWED')
      const controller = new AbortController()
      const signal = controller.signal
      const requestId = String(response.getHeader('X-Request-ID'))
      let actorId: string | null = null
      let resourceId: string | null = null
      response.once('close', () => { if (!response.writableFinished) controller.abort() })
      if (audit) {
        let sent = false
        const record = (status: number) => {
          if (sent) return
          sent = true
          void Promise.resolve().then(() => audit.record({
            requestId, actorId, action, resourceId, status, timestamp: new Date().toISOString(),
          })).catch(() => diagnostic({ requestId, code: 'AUDIT_WRITE_FAILED' }))
        }
        response.once('finish', () => record(response.statusCode))
        response.once('close', () => record(499))
      }
      const principal = await authenticate(security, request, signal)
      actorId = principal.id
      resourceId = identifier.safeParse(request.params.id).data ?? null
      const data = await handle({ request, response, principal, signal })
      if (!response.headersSent && !response.destroyed) response.json({ schemaVersion: 1, data })
    })
  }

  if (probeAppsScript) get('/integration', 'integration.probe', async ({ request, principal, signal }) => {
    validated(emptyQuery, request.query)
    await authorize(security, principal, { kind: 'dashboard-wide' }, signal)
    await probeAppsScript(signal)
    return { appsScript: 'reachable', drive: 'verified-on-pdf-request' }
  })

  get('/overview', 'overview.read', async ({ request, principal, signal }) => {
    const { range } = validated(rangeQuery, request.query)
    await authorize(security, principal, { kind: 'dashboard-wide' }, signal)
    return repository.overview(range, signal)
  })
  get('/candidates', 'candidate.list', async ({ request, principal, signal }) => {
    const query = validated(pageQuery, request.query)
    await authorize(security, principal, { kind: 'dashboard-wide' }, signal)
    return repository.candidates(query, signal)
  })
  router.all('/candidates/facets', () => { throw new ApiError(404, 'NOT_FOUND') })
  get('/candidates/:id', 'candidate.read', async ({ request, principal, signal }) => {
    const id = validated(identifier, request.params.id)
    const { applicationId } = validated(candidateQuery, request.query)
    await authorize(security, principal, { kind: 'candidate', id }, signal)
    const result = await repository.candidate(id, applicationId, signal)
    // A scoped detail response must not disclose IDs through navigation.
    if (result.navigation) {
      const { previousId, nextId } = result.navigation
      result.navigation = {
        ...result.navigation,
        previousId: previousId && await security.authorize(principal, { kind: 'candidate', id: previousId }, signal) ? previousId : null,
        nextId: nextId && await security.authorize(principal, { kind: 'candidate', id: nextId }, signal) ? nextId : null,
      }
    }
    return result
  })
  get('/ai-tasks', 'task.list', async ({ request, principal, signal }) => {
    const query = validated(taskPageQuery, request.query)
    await authorize(security, principal, { kind: 'dashboard-wide' }, signal)
    return repository.tasks(query, signal)
  })
  get('/ai-tasks/:id', 'task.read', async ({ request, principal, signal }) => {
    const id = validated(identifier, request.params.id)
    validated(emptyQuery, request.query)
    await authorize(security, principal, { kind: 'task', id }, signal)
    const item = await repository.task(id, signal)
    if (item.candidateId) await authorize(security, principal, { kind: 'candidate', id: item.candidateId }, signal)
    return item
  })
  get('/resumes/:id/content', 'resume.read', async ({ request, response, principal, signal }) => {
    const id = validated(identifier, request.params.id)
    const query = validated(pdfQuery, request.query)
    const resume = await repository.resolveResume(id, signal)
    await authorize(security, principal, { kind: 'resume', id, candidateId: resume.candidateId }, signal)
    if (resume.fileSize < 1 || resume.fileSize > maxPdfBytes) throw new ApiError(413, 'PDF_TOO_LARGE')
    let range
    try {
      range = parseRange(request.get('range'), resume.fileSize)
    } catch (error) {
      response.setHeader('Content-Range', `bytes */${resume.fileSize}`)
      throw error
    }
    const stream = await storage.open(resume, range, signal)
    const length = range ? range.end - range.start + 1 : resume.fileSize
    if (range) response.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${resume.fileSize}`)
    response.status(range ? 206 : 200).set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': disposition(resume.fileName, query.disposition),
      'Content-Length': String(length),
      'Accept-Ranges': 'bytes',
    })
    try {
      await pipeline(stream, exactBytes(length), response, { signal })
    } catch (error) {
      if (!(signal.aborted && error instanceof Error && error.name === 'AbortError')) {
        diagnostic({ requestId: String(response.getHeader('X-Request-ID')), code: 'PDF_STREAM_INTERRUPTED' })
      }
      response.destroy()
    }
  })
  return router
}
