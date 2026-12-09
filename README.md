# FOODCOM ATS

Standalone internal recruitment dashboard project. Use a local synthetic environment for development.

## Startup

Requires Node.js 24 and npm.

```powershell
npm.cmd ci
npm.cmd run dev
```

Vite serves the dashboard at `http://127.0.0.1:4317`. Open `/login` and use the synthetic demo credentials displayed on the page.

| Field | Demo value |
| --- | --- |
| Email | `recruitment@foodcom.example` |
| Password | `FoodcomDemo04` |

Remember me retains the local expiry marker across browser restarts. Signing out clears the marker. Mock authentication is for demonstration only and is not a production security boundary. No password is stored in browser storage.

## Verification

```powershell
npm.cmd run typecheck
npm.cmd test
npx.cmd playwright install chromium
npm.cmd run test:e2e
npm.cmd run build
npm.cmd audit
```

For a local production check, run `npm.cmd start` after building. Express serves the frontend and gateway on port 3000 by default. Set `PORT` to choose another port. See [RENDER_DEPLOYMENT.md](RENDER_DEPLOYMENT.md) for deployment settings.

The browser suite starts a development server on port 4326 and saves representative screenshots to `output/playwright/`. It includes axe scans for both languages. Set `FOODCOM_TEST_BASE_URL` to use an existing dev server or `FOODCOM_CHROMIUM_PATH` to use a compatible local Chromium executable.

## Current milestone

The read-only Google gateway supports an environment-configured administrator and private Drive PDF streaming. Use [RENDER_DEPLOYMENT.md](RENDER_DEPLOYMENT.md) to configure the live service. Local synthetic data remains the default for isolated development. The [Dashboard API specification](DASHBOARD_API.md) records the implemented subset and remaining contract gaps.

Phase 07 adds AI Monitor and Settings. Use AI Monitor to inspect queue state, filter processing tasks, and open the exact candidate application associated with a resume. Settings applies language, sidebar, table density, default page size, and monitor refresh preferences immediately. Choose the Admin demo role in Settings to simulate a retry for a failed task. HR can inspect the queue and candidate records. The role and simulated retries reset on workspace reload or sign-out. No live processing runs.

After sign-in, use `?demoData=empty` or `?demoData=error` on `/dashboard`, `/candidates`, a candidate profile, or `/ai-monitor`. The error scenario fails the first snapshot read in the demo workspace. Retry then loads the regular synthetic records. Visit `/__showcase` in development to inspect the shared components.

The 52 fictional PDFs ship with the demo. To regenerate them after editing the fixtures, run `node scripts/generate-synthetic-resumes.mjs` after installing Playwright Chromium.

Official FOODCOM assets have yet to be supplied, so the interface uses the company name in plain text.

- [Architecture and API mapping](ARCHITECTURE.md)
- [Design system](DESIGN.md)
- [Workspace conventions](AGENTS.md)
