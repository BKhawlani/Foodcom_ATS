import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createConfiguredApp } from './app'
import { loadConfig } from './config'

function start() {
  const config = loadConfig(process.env)
  const distDirectory = resolve('dist')
  if (!existsSync(resolve(distDirectory, 'index.html'))) throw new Error('Run npm run build before starting the gateway')
  const app = createConfiguredApp(config, { distDirectory, syntheticAssetDirectory: resolve('src/data/resumes') })
  const server = app.listen(config.port, '0.0.0.0')
  server.headersTimeout = 10_000
  server.requestTimeout = 30_000
  server.keepAliveTimeout = 5_000
  server.once('listening', () => console.info(`Dashboard gateway listening on port ${config.port}`))
  server.once('error', () => {
    console.error('Dashboard gateway could not bind the configured port')
    process.exitCode = 1
  })

  function shutdown() {
    const deadline = setTimeout(() => server.closeAllConnections(), 10_000)
    deadline.unref()
    server.close(() => clearTimeout(deadline))
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}

try {
  start()
} catch (error) {
  // Only display approved startup errors. Third-party errors may contain credential paths.
  const message = error instanceof Error ? error.message : ''
  const safe = /^(Invalid gateway environment configuration|Google mode requires ATS_WEB_APP_URL, DASHBOARD_API_SECRET, GOOGLE_APPLICATION_CREDENTIALS, and a 64-hex-character SESSION_SECRET|Invalid dashboard administrator configuration|Invalid Google Drive service account configuration|DASHBOARD_PUBLIC_ORIGIN must be a canonical HTTPS origin or a development loopback origin|ATS_WEB_APP_URL must be an Apps Script deployment URL|Run npm run build before starting the gateway|Protected data requires a server-side authentication and authorization implementation|Synthetic API mode requires the mock data source|API mode requires a current dashboard build)$/
  console.error(safe.test(message) ? message : 'Dashboard gateway startup failed')
  process.exitCode = 1
}
