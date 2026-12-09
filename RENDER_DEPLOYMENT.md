# FOODCOM ATS on Render

FOODCOM ATS runs as one Node.js Web Service. Express serves the Vite build, the read-only Google gateway, and private resume responses from the same origin. The temporary administrator has access to the entire configured workspace. Use one Render instance until shared sessions and rate limiting are implemented.

## Render settings

| Setting | Value |
| --- | --- |
| Service type | Web Service |
| Runtime | Node.js 24 |
| Root directory | Repository root |
| Build command | `npm ci --include=dev && npm run build` |
| Start command | `npm start` |
| Health check path | `/health` |
| Auto-deploy | Off for manual releases |
| Instance count | 1 |
| Memory | At least 512 MB for Node and scrypt login verification |
| Port | Render supplies `PORT`. Express binds to `0.0.0.0`. |

Commit source, the lockfile, and the blank `.env.example`. Keep actual environment and credential files out of Git. If Apps Script credentials ever appeared in an example file or another shared location, rotate them before deployment. [Render Web Services](https://render.com/docs/web-services) · [Render Node version](https://render.com/docs/node-version)

## Environment and secrets

| Variable | Live deployment value |
| --- | --- |
| `NODE_ENV` | `production` |
| `DASHBOARD_DATA_SOURCE` | `google` |
| `DASHBOARD_SYNTHETIC_API` | `off` |
| `DASHBOARD_PUBLIC_ORIGIN` | Exact HTTPS origin, for example `https://your-service.onrender.com`. Omit the trailing slash. |
| `DASHBOARD_ADMIN_EMAIL` | The administrator's sign-in email |
| `DASHBOARD_ADMIN_PASSWORD_HASH` | Full `scrypt:v1:…` output from the local generator |
| `SESSION_SECRET` | Independent random secret of 64 hexadecimal characters |
| `ATS_WEB_APP_URL` | Canonical Apps Script deployment URL ending in `/macros/s/DEPLOYMENT_ID/exec` |
| `DASHBOARD_API_SECRET` | Fresh dashboard-specific Apps Script secret |
| `GOOGLE_APPLICATION_CREDENTIALS` | `/etc/secrets/dashboard-drive-credentials.json` |

From a private local terminal, run the following commands. The password prompt hides input. Paste the resulting password hash and independent session secret into their respective Render environment fields. Keep the plaintext password in your password manager.

```sh
node scripts/hash-admin-password.mjs
node -p "require('node:crypto').randomBytes(32).toString('hex')"
```

In **Render → Environment → Secret Files**, add `dashboard-drive-credentials.json` with the authorized Google service-account JSON. The gateway uses the read-only Drive scope and validates the credential type, email, and RSA key before startup. The service account still needs existing access to the private resume files. Keep credentials in Render's managed secret configuration. Applicant PDFs stream through Express and have no persistent filesystem destination. [Render Secret Files](https://render.com/docs/configure-environment-variables) · [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)

## Verification

Build locally using Node.js 24:

```sh
npm ci --include=dev
npm run typecheck
npm test -- server
npm run build
npm start
```

The default `mock` mode runs without credentials. The optional isolated API demo requires `DASHBOARD_DATA_SOURCE=mock` and `DASHBOARD_SYNTHETIC_API=on`. Google mode rejects that combination. With missing or invalid live configuration the process exits before listening.

After manual deployment with valid live settings:

1. Request `/health`. Expect `200` and a local health response. This does not probe Google.
2. In a signed-out browser, confirm `/api/dashboard/overview` and a resume content URL return `401`.
3. Sign in with the configured administrator. From the same origin, request `/api/dashboard/integration`. It reports the Apps Script health probe without returning the upstream payload. A PDF request separately verifies Drive access.
4. Check overview, candidate pagination, application history, and AI task detail. Verify a private resume previews, pages, and downloads. Where possible, check a byte range returns `206` and an out-of-bounds range returns `416`.
5. Sign out and confirm previously accessible API and PDF URLs return `401` again. A process restart ends existing sessions.

For upstream errors, use the gateway request ID and fixed error code in the response to correlate redacted logs. A successful startup validates local configuration, while the authenticated probe and read actions verify remote availability and data compatibility. Review [DASHBOARD_API.md](DASHBOARD_API.md) for unsupported Google filters, sorting, ranges, and optional metrics.

Sessions and the login rate limit are bounded and process-local. The session expires after eight hours, and Remember Me retains the cookie within that same limit. User management, multi-user RBAC, shared session storage, and durable audit storage remain deferred. Keep the administrator account restricted to the designated operator.
