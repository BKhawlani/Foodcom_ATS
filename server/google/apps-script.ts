import { z } from 'zod'
import type { ZodType } from 'zod'
import { appsScriptUrl } from '../config'
import { ApiError, invalidUpstream, missingRecord } from '../errors'

export const actions = {
  health: 'dashboard_health',
  overview: 'dashboard_get_overview',
  candidates: 'dashboard_list_candidates',
  candidate: 'dashboard_get_candidate',
  tasks: 'dashboard_list_ai_tasks',
  task: 'dashboard_get_ai_task',
  resume: 'dashboard_resolve_resume',
} as const
type DataAction = Exclude<typeof actions[keyof typeof actions], typeof actions.health>

const result = z.discriminatedUnion('success', [
  z.object({ success: z.literal(true), data: z.record(z.string(), z.unknown()) }),
  z.object({ success: z.literal(false), code: z.string().max(100) }),
])
const health = z.object({
  success: z.literal(true), service: z.string(), version: z.union([z.string(), z.number()]),
  status: z.string(), timestamp: z.iso.datetime({ offset: true }),
})
const rejection = z.object({ success: z.literal(false), code: z.string().max(100) })

function upstreamRejection(code: string) {
  switch (code) {
    case 'NOT_FOUND': case 'CANDIDATE_NOT_FOUND': case 'TASK_NOT_FOUND': case 'AI_TASK_NOT_FOUND': case 'RESUME_NOT_FOUND':
      return missingRecord()
    case 'INVALID_REQUEST': case 'INVALID_PARAMS': case 'INVALID_PARAMETER':
      return new ApiError(400, 'INVALID_REQUEST')
    case 'RATE_LIMITED': return new ApiError(429, 'RATE_LIMITED')
    case 'TEMPORARILY_UNAVAILABLE': return new ApiError(503, 'UPSTREAM_UNAVAILABLE')
    default: return new ApiError(502, 'UPSTREAM_REJECTED')
  }
}

async function readJson(response: Response, limit: number): Promise<unknown> {
  const length = response.headers.get('content-length')
  if (!response.body || (length !== null && Number(length) > limit) ||
      response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    await response.body?.cancel()
    throw invalidUpstream()
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let body = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return JSON.parse(body + decoder.decode()) as unknown
      size += value.byteLength
      if (size > limit) throw invalidUpstream()
      body += decoder.decode(value, { stream: true })
    }
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) throw invalidUpstream()
    throw error
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export class AppsScriptClient {
  private readonly target: string
  constructor(
    target: URL, private readonly secret: string, private readonly request = fetch,
    private readonly timeoutMs = 12_000, private readonly maxBytes = 2_000_000,
  ) {
    this.target = appsScriptUrl(target.href).href
  }

  private async post(action: typeof actions[keyof typeof actions], params: object, signal: AbortSignal) {
    const timeout = AbortSignal.timeout(this.timeoutMs)
    const combined = AbortSignal.any([signal, timeout])
    try {
      let response = await this.request(this.target, {
        method: 'POST', redirect: 'manual', signal: combined,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ action, api_secret: this.secret, params }),
      })
      if (response.status === 302 || response.status === 303) {
        const redirect = URL.parse(response.headers.get('location') ?? '')
        await response.body?.cancel()
        if (redirect?.origin !== 'https://script.googleusercontent.com' || redirect.pathname !== '/macros/echo' ||
            redirect.username || redirect.password || redirect.hash) throw invalidUpstream()
        response = await this.request(redirect, {
          method: 'GET', redirect: 'error', signal: combined, headers: { Accept: 'application/json' },
        })
      }
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 429) throw new ApiError(429, 'RATE_LIMITED')
        if (response.status === 503) throw new ApiError(503, 'UPSTREAM_UNAVAILABLE')
        throw new ApiError(502, 'UPSTREAM_REJECTED')
      }
      return await readJson(response, this.maxBytes)
    } catch (error) {
      if (timeout.aborted) throw new ApiError(504, 'UPSTREAM_TIMEOUT')
      if (error instanceof ApiError) throw error
      throw new ApiError(502, 'UPSTREAM_UNAVAILABLE')
    }
  }

  async data<T>(action: DataAction, params: object, schema: ZodType<T>, signal: AbortSignal): Promise<T> {
    const parsed = result.safeParse(await this.post(action, params, signal))
    if (!parsed.success) throw invalidUpstream()
    if (!parsed.data.success) throw upstreamRejection(parsed.data.code)
    const data = schema.safeParse(parsed.data.data)
    if (!data.success) throw invalidUpstream()
    return data.data
  }

  async health(signal: AbortSignal) {
    const response = await this.post(actions.health, {}, signal)
    const failed = rejection.safeParse(response)
    if (failed.success) throw upstreamRejection(failed.data.code)
    const parsed = health.safeParse(response)
    if (!parsed.success) throw invalidUpstream()
    return parsed.data
  }
}
