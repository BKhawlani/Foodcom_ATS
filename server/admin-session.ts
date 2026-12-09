import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { Router, json } from 'express'
import type { Request } from 'express'
import { z } from 'zod'
import { ApiError } from './errors'
import { verifyPassword } from './password.mjs'
import type { GatewaySecurity } from './security'

export interface AdminConfiguration {
  email: string
  passwordHash: string
  origin: string
  sessionSecret: string
  production: boolean
}

const lifetime = 8 * 60 * 60 * 1000
const loginWindow = 15 * 60 * 1000
const input = z.strictObject({ email: z.email().max(254), password: z.string().min(1).max(256), remember: z.boolean() })
const tokenPattern = /^[0-9a-f]{64}$/

export function adminSessions(config: AdminConfiguration, now = Date.now) {
  const router = Router()
  const sessions = new Map<string, { expiresAt: number; csrfToken: string }>()
  const cookieName = config.production ? '__Host-foodcom_admin' : 'foodcom.admin_session'
  const attributes = { httpOnly: true, secure: config.production, sameSite: 'strict' as const, path: '/' }
  let started = now()
  let attempts = 0
  let deriving = false

  function digest(value: string) {
    return createHmac('sha256', Buffer.from(config.sessionSecret, 'hex')).update(value).digest('hex')
  }

  function key(request: Request) {
    const matches = request.get('cookie')?.split(';').map((part) => part.trim()).filter((part) => part.startsWith(`${cookieName}=`))
    const value = matches?.length === 1 ? matches[0]?.slice(cookieName.length + 1) : undefined
    return value && tokenPattern.test(value) ? digest(value) : null
  }

  function active(request: Request) {
    const id = key(request)
    const session = id ? sessions.get(id) : undefined
    if (session && session.expiresAt > now()) return session
    if (id) sessions.delete(id)
    return null
  }

  function origin(request: Request) {
    if (request.get('origin') !== config.origin || request.get('sec-fetch-site') === 'cross-site') throw new ApiError(403, 'FORBIDDEN')
  }

  router.use((_request, response, next) => { response.set('Cache-Control', 'private, no-store'); next() })
  router.get('/', (request, response) => {
    const session = active(request)
    if (!session) throw new ApiError(401, 'UNAUTHENTICATED')
    response.json({ schemaVersion: 1, data: { ...session, email: config.email } })
  })
  router.post('/', (request, _response, next) => { origin(request); next() }, json({ limit: '2kb' }), async (request, response) => {
    const credentials = input.safeParse(request.body)
    if (!credentials.success) throw new ApiError(400, 'INVALID_REQUEST')
    if (now() - started >= loginWindow) { started = now(); attempts = 0 }
    // The process-wide allowance does not depend on client-controlled proxy headers.
    if (attempts >= 8 || deriving) {
      response.set('Retry-After', String(deriving ? 1 : Math.max(1, Math.ceil((started + loginWindow - now()) / 1000))))
      throw new ApiError(429, 'RATE_LIMITED')
    }
    attempts++
    deriving = true
    let verified
    try { verified = await verifyPassword(credentials.data.password, config.passwordHash) }
    finally { deriving = false }
    if (!verified || credentials.data.email.toLowerCase() !== config.email) throw new ApiError(401, 'UNAUTHENTICATED')
    if (response.destroyed) return
    const previous = key(request)
    if (previous) sessions.delete(previous)
    for (const [id, session] of sessions) if (session.expiresAt <= now()) sessions.delete(id)
    const oldest = sessions.keys().next().value
    if (sessions.size >= 16 && oldest) sessions.delete(oldest)
    const token = randomBytes(32).toString('hex')
    const session = { expiresAt: now() + lifetime, csrfToken: randomBytes(32).toString('hex') }
    sessions.set(digest(token), session)
    response.cookie(cookieName, token, { ...attributes, maxAge: credentials.data.remember ? lifetime : undefined })
    response.status(201).json({ schemaVersion: 1, data: { ...session, email: config.email } })
  })
  router.delete('/', (request, response) => {
    origin(request)
    const session = active(request)
    if (session) {
      const token = request.get('x-csrf-token')
      if (!token || !tokenPattern.test(token) || !timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(session.csrfToken, 'hex'))) {
        throw new ApiError(403, 'FORBIDDEN')
      }
      const id = key(request)
      if (id) sessions.delete(id)
    }
    response.clearCookie(cookieName, attributes).sendStatus(204)
  })

  const security: GatewaySecurity = {
    mode: 'server-session',
    authenticate: async (request) => active(request) ? { id: 'configured-admin', role: 'admin', origin: 'server-session' } : null,
    authorize: async (principal) => principal.origin === 'server-session' && principal.id === 'configured-admin' && principal.role === 'admin',
  }
  return { router, security }
}
