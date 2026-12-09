import type { Request } from 'express'
import { ApiError } from './errors'

export interface Principal {
  id: string
  role: 'hr' | 'admin'
  origin: 'synthetic' | 'server-session'
}

export type Resource =
  | { kind: 'dashboard-wide' }
  | { kind: 'candidate' | 'task'; id: string }
  | { kind: 'resume'; id: string; candidateId: string }

export interface GatewaySecurity {
  mode: 'disabled' | 'synthetic' | 'server-session'
  authenticate(request: Request, signal: AbortSignal): Promise<Principal | null>
  // A dashboard-wide grant must cover the entire upstream dataset while scoped listing is unavailable.
  authorize(principal: Principal, resource: Resource, signal: AbortSignal): Promise<boolean>
  rateLimit?(principal: Principal, signal: AbortSignal): Promise<boolean>
}

export const denyByDefault: GatewaySecurity = {
  mode: 'disabled', authenticate: async () => null, authorize: async () => false,
}

export function requireServerSecurity(dataClass: 'synthetic' | 'protected', security: GatewaySecurity) {
  if (dataClass === 'protected' && security.mode !== 'server-session') {
    throw new Error('Protected data requires a server-side authentication and authorization implementation')
  }
}

export async function authenticate(security: GatewaySecurity, request: Request, signal: AbortSignal) {
  const principal = await security.authenticate(request, signal)
  if (!principal || principal.origin !== security.mode || (principal.role !== 'hr' && principal.role !== 'admin')) {
    throw new ApiError(401, 'UNAUTHENTICATED')
  }
  if (security.rateLimit && !await security.rateLimit(principal, signal)) throw new ApiError(429, 'RATE_LIMITED')
  return principal
}

export async function authorize(security: GatewaySecurity, principal: Principal, resource: Resource, signal: AbortSignal) {
  if (!await security.authorize(principal, resource, signal)) {
    throw new ApiError(resource.kind === 'dashboard-wide' ? 403 : 404, resource.kind === 'dashboard-wide' ? 'FORBIDDEN' : 'NOT_FOUND')
  }
}

export interface AuditSink {
  record(event: {
    requestId: string
    actorId: string | null
    action: string
    resourceId: string | null
    status: number
    timestamp: string
  }): void | Promise<void>
}
