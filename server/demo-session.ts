import { randomBytes, timingSafeEqual } from 'node:crypto'
import { Router, json } from 'express'
import type { Request } from 'express'
import { z } from 'zod'
import { demoCredentials } from '../src/features/login/demo-auth'
import { ApiError } from './errors'
import type { GatewaySecurity } from './security'

const cookieName = 'foodcom.synthetic_api'
const input = z.strictObject({ email: z.email().max(254), password: z.string().min(1).max(128), remember: z.boolean() })
const hour = 3_600_000

function cookie(request: Request) {
  return /(?:^|;\s*)foodcom\.synthetic_api=([a-f0-9]{64})(?:;|$)/.exec(request.get('cookie') ?? '')?.[1]
}

export function syntheticSessions(production: boolean) {
  const sessions = new Map<string, number>()
  const router = Router()
  const attributes = { httpOnly: true, sameSite: 'strict' as const, secure: production, path: '/api/dashboard' }

  function expiresAt(request: Request) {
    const token = cookie(request)
    const expiry = token ? sessions.get(token) : undefined
    if (expiry && expiry > Date.now()) return expiry
    if (token) sessions.delete(token)
    return null
  }

  function validateOrigin(request: Request) {
    const origin = URL.parse(request.get('origin') ?? '')
    if (!origin || !['http:', 'https:'].includes(origin.protocol) || origin.host !== request.get('host') ||
        request.get('sec-fetch-site') === 'cross-site' ||
        (production && origin.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))) {
      throw new ApiError(403, 'FORBIDDEN')
    }
  }

  router.use((_request, response, next) => { response.set('Cache-Control', 'private, no-store'); next() })
  router.get('/', (request, response) => {
    const expiry = expiresAt(request)
    if (!expiry) throw new ApiError(401, 'UNAUTHENTICATED')
    response.json({ schemaVersion: 1, data: { expiresAt: expiry } })
  })
  router.post('/', json({ limit: '2kb' }), (request, response) => {
    validateOrigin(request)
    const value = input.safeParse(request.body)
    if (!value.success) throw new ApiError(400, 'INVALID_REQUEST')
    const { email, password, remember } = value.data
    const expected = Buffer.from(demoCredentials.password)
    const supplied = Buffer.from(password)
    if (email.toLowerCase() !== demoCredentials.email || supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) {
      throw new ApiError(401, 'UNAUTHENTICATED')
    }
    const current = cookie(request)
    if (current) sessions.delete(current)
    const now = Date.now()
    for (const [key, expiry] of sessions) if (expiry <= now) sessions.delete(key)
    if (sessions.size >= 512) throw new ApiError(429, 'RATE_LIMITED')
    const token = randomBytes(32).toString('hex')
    const lifetime = remember ? 7 * 24 * hour : 8 * hour
    sessions.set(token, now + lifetime)
    response.cookie(cookieName, token, { ...attributes, maxAge: remember ? lifetime : undefined })
    response.status(201).json({ schemaVersion: 1, data: { expiresAt: now + lifetime } })
  })
  router.delete('/', (request, response) => {
    validateOrigin(request)
    const token = cookie(request)
    if (token) sessions.delete(token)
    response.clearCookie(cookieName, attributes).sendStatus(204)
  })

  const security: GatewaySecurity = {
    mode: 'synthetic',
    authenticate: async (request) => expiresAt(request) ? { id: 'synthetic-recruitment', role: 'hr', origin: 'synthetic' } : null,
    authorize: async (principal) => principal.origin === 'synthetic',
  }
  return { router, security }
}
