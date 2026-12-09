import { z } from 'zod'
import { readDriveIdentity } from './drive-config'
import { validPasswordHash } from './password.mjs'

const environment = z.object({
  PORT: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(65535)).prefault('3000'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DASHBOARD_DATA_SOURCE: z.enum(['mock', 'google']).default('mock'),
  DASHBOARD_SYNTHETIC_API: z.enum(['off', 'on']).default('off'),
  ATS_WEB_APP_URL: z.string().optional(),
  DASHBOARD_API_SECRET: z.string().optional(),
  GOOGLE_APPLICATION_CREDENTIALS: z.string().optional(),
  SESSION_SECRET: z.string().optional(),
  DASHBOARD_ADMIN_EMAIL: z.string().optional(),
  DASHBOARD_ADMIN_PASSWORD_HASH: z.string().optional(),
  DASHBOARD_PUBLIC_ORIGIN: z.string().optional(),
})

export function appsScriptUrl(input: string) {
  const url = URL.parse(input)
  if (!url || !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(input)) {
    throw new Error('ATS_WEB_APP_URL must be an Apps Script deployment URL')
  }
  return url
}

export function loadConfig(env: NodeJS.ProcessEnv) {
  const parsed = environment.safeParse(env)
  if (!parsed.success) throw new Error('Invalid gateway environment configuration')
  const values = parsed.data
  const port = values.PORT
  const production = values.NODE_ENV === 'production'
  const syntheticApi = values.DASHBOARD_SYNTHETIC_API === 'on'
  if (values.DASHBOARD_DATA_SOURCE === 'mock') return { source: 'mock' as const, port, production, syntheticApi }
  if (syntheticApi) throw new Error('Synthetic API mode requires the mock data source')
  const { ATS_WEB_APP_URL, DASHBOARD_API_SECRET, GOOGLE_APPLICATION_CREDENTIALS, SESSION_SECRET,
    DASHBOARD_ADMIN_EMAIL, DASHBOARD_ADMIN_PASSWORD_HASH, DASHBOARD_PUBLIC_ORIGIN } = values
  if (!ATS_WEB_APP_URL || !DASHBOARD_API_SECRET?.trim() || !GOOGLE_APPLICATION_CREDENTIALS?.trim() ||
      !SESSION_SECRET || !/^[0-9a-fA-F]{64}$/.test(SESSION_SECRET)) {
    throw new Error('Google mode requires ATS_WEB_APP_URL, DASHBOARD_API_SECRET, GOOGLE_APPLICATION_CREDENTIALS, and a 64-hex-character SESSION_SECRET')
  }
  const email = z.email().max(254).safeParse(DASHBOARD_ADMIN_EMAIL?.trim().toLowerCase())
  if (!email.success || !validPasswordHash(DASHBOARD_ADMIN_PASSWORD_HASH)) throw new Error('Invalid dashboard administrator configuration')
  const origin = URL.parse(DASHBOARD_PUBLIC_ORIGIN ?? '')
  const testingLoopback = !production && origin?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
  if (!origin || origin.origin !== DASHBOARD_PUBLIC_ORIGIN || (origin.protocol !== 'https:' && !testingLoopback)) {
    throw new Error('DASHBOARD_PUBLIC_ORIGIN must be a canonical HTTPS origin or a development loopback origin')
  }
  const url = appsScriptUrl(ATS_WEB_APP_URL)
  return {
    source: 'google' as const, port, production, url, secret: DASHBOARD_API_SECRET,
    driveIdentity: readDriveIdentity(GOOGLE_APPLICATION_CREDENTIALS),
    admin: { email: email.data, passwordHash: DASHBOARD_ADMIN_PASSWORD_HASH, origin: origin.origin, sessionSecret: SESSION_SECRET, production },
  }
}
