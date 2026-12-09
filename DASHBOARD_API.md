# FOODCOM Dashboard API

## Live single-admin mode

The live gateway uses `GET`, `POST`, and `DELETE /api/dashboard/session` for the configured administrator. Successful session reads and login return expiry, email, and an in-memory CSRF token. Login requires the configured same origin. Logout also requires the session-bound `X-CSRF-Token` while the session is active. The opaque cookie is HttpOnly, SameSite Strict, and Secure on Render. Applicant and PDF routes require the server session. The synthetic session endpoint is unavailable in Google mode.

`GET /api/dashboard/integration` is an authenticated Apps Script health probe with a redacted response. It leaves Drive access verification to the protected resume route. Live mode uses Google pagination and the source's overview scope. The UI hides unsupported search, filters, sorting, and range controls. Unavailable summaries are shown as unavailable. AI retry remains unimplemented in live mode. See [RENDER_DEPLOYMENT.md](RENDER_DEPLOYMENT.md) for activation and manual checks.

Phase 09 implementation specification. Use the same-origin base path `/api/dashboard`. Validate this contract against an authorized, redacted source schema before connecting live data.

## Phase 09.3 gateway behavior

- The Express gateway implements health and the six dashboard read routes for overview, candidates, candidate detail, AI tasks, task detail, and protected PDF content. `GET /health` checks the local process. The Apps Script health action is available to the adapter for internal diagnostics.
- List requests accept `page` (1–99,999) and `pageSize` (10, 25, 50), forwarded upstream as `page` and `limit`. Responses map `data.pagination` into `page`, `pageSize`, `total`, and `totalPages`. Fields such as `asOf` remain null when the upstream omits them.
- Explicit overview range, list search `q`, and AI task status/provider filters work with the synthetic server repository. The Google adapter returns `400 UNSUPPORTED_QUERY` for these parameters pending upstream verification. Arbitrary parameters, sorting, and advanced filters return `400 INVALID_REQUEST`. Candidate facets, view tokens, settings, sessions, and live retries are later work.
- Candidate details forward `candidate_id` and select `applicationId` locally within the returned history, falling back to the returned latest application. The task and resume lookups forward `task_id` and `resume_id`. Confirm these input names and the provisional nested field mappings against redacted upstream examples before enabling live access.
- Unavailable overview metrics, provider and task counts, extracted fields, and timestamps remain null. Overview and task counts are never inferred from a single page. The Google profile response leaves analysis summaries and navigation null until their source relationships are verified.
- The runtime denies applicant API access by default. Google mode requires an explicitly supplied server-session security implementation. When that is available, aggregate and list permissions require access to the full upstream dataset until server-scoped reads exist. Candidate, task and resume routes require resource checks.

## Phase 09.4 synthetic API integration

Enable `DASHBOARD_SYNTHETIC_API=on` with `DASHBOARD_DATA_SOURCE=mock`. Express marks the served HTML as API mode. The browser uses same-origin requests and endpoint-specific query caches, with no automatic fallback to its local repository. `GET`, `POST`, and `DELETE /demo-session` restore, create, and revoke the synthetic session. Demo cookies are separate from browser-local expiry markers and rejected by protected providers. The production session endpoints in the target contract below remain future work.

Candidate discovery uses server pagination and search. AI Monitor uses server pagination, search, status and provider filters, task detail reads and the existing refresh preferences. The connected workspace keeps column visibility, row selection, and page-size preferences. Sorting, advanced candidate filters, filtered previous/next navigation, local failure-scenario parameters, and simulated retry remain available in the standalone local demo. The API profile uses the neighbor IDs and latest application ID supplied by Express. PDF.js uses the same-origin resume content URL with range requests and the attachment URL for download. No Drive file IDs enter the browser.

## Transport and session

- JSON requests and responses use UTF-8. Successful JSON replies contain `{ schemaVersion: 1, data: T }`. Empty lists return `200` with empty arrays and zero totals. Successful sign-out returns `204`.
- Use HTTPS and an opaque, server-issued session cookie with `Secure`, `HttpOnly`, and `SameSite=Lax`. Resolve identity and permissions server-side on every request. Rotate the session at sign-in and revoke it at sign-out or expiry. Rate-limit sign-in and use a generic credential error.
- Require a trusted `Origin` and a session-bound `X-CSRF-Token` for authenticated mutations. Validate origin on sign-in. Return the CSRF token from session endpoints for in-memory use. Scope cache entries to the current principal and workspace, abort in-flight requests and clear sensitive cached data on sign-out or session expiry.
- HR and Admin can read authorized dashboard data and resumes. Admin alone can request an analysis retry. Enforce workspace and resource scope on candidate, application, resume, and task lookups. Return `404` for missing or out-of-scope IDs and `403` for a role missing the operation permission. Resolve workspace and role from the session.
- Never ship the demo account, client role switch, synthetic PDF resolver, or Careers API credentials in the connected build. Keep the synthetic adapter behind an explicit demo build mode.

| Endpoint | Request | Successful `data` |
| --- | --- | --- |
| `POST /session` | `{ email: string, password: string, remember: boolean }` | `Session` |
| `GET /session` | Session cookie | `Session` |
| `DELETE /session` | Cookie and CSRF token | `204` |
| `GET /overview` | `range=7\|30\|90\|all`, default `30` | `Overview` |
| `GET /candidates` | Search, filters, sort, page and size below | `Page<CandidateRow>` with `viewToken: string` |
| `GET /candidates/facets` | Optional `q` and current candidate filters | `{ asOf, facets: { field, title, education, specialization, city, skill, status } }`. Each facet is an array of `{ key: string, value: string \| null, missing: boolean }`. |
| `GET /candidates/:id` | Optional `applicationId` and `viewToken` | `CandidateDetail` |
| `GET /ai-tasks` | `q`, `status`, `provider`, `sort`, `direction`, `page`, `pageSize` | `Page<TaskRow>` with unfiltered `statusCounts` and `providerCounts` |
| `GET /ai-tasks/:id` | Task ID | `TaskDetail` |
| `POST /ai-tasks/:id/retry` | Empty body, CSRF token and `Idempotency-Key` | `202` with the updated `TaskDetail` |
| `GET /settings` | Session cookie | `{ environment: string, reportingTimeZone: string, providers: { provider, model: string }[] }` |
| `GET /resumes/:id/content` | Optional `disposition=inline\|attachment` and HTTP `Range` | Authorized PDF bytes |

`Session` contains `{ user: { id, displayName, email, role: 'hr' | 'admin' }, expiresAt, csrfToken }`. Account details come from the session. UI preferences can remain in local storage. Settings exposes the approved read-only provider codes and display model names. Keep provider endpoints, tokens, prompts, and raw diagnostics server-side.

## Lists and reporting

- `Page<T>` contains `{ items: T[], page: number, pageSize: 10 | 25 | 50, total: number, asOf: string }`. Use one-based pages and default size 10. `total` counts all matching rows before pagination. A valid page beyond the current result set returns an empty array with the current total. The client may then request the last valid page. Apply filtering and a stable sort before paging. Append entity ID ascending to resolve ties, and sort missing values last in both directions. Cap trimmed search text at 200 characters and repeated facet values at 20 per group.
- Candidates defaults to `sort=appliedAt&direction=desc`. Allow `name`, `currentTitle`, `preferredField`, `yearsOfExperience`, `education`, `specialization`, `city`, `appliedAt`, `analysisStatus`, `email`, `phone`, and `applicationCount` where supported by the UI. Do not use nationality or country as ranking or filtering inputs.
- Candidate filters use repeated `field`, `title`, `education`, `specialization`, `city`, `skill`, and `status` parameters. Match any selected value within a group and combine groups with AND. Publish a reserved missing-value key with the facets. A text facet option has `{ key, value, missing }`, with `value: null` for missing. Accept inclusive `experienceMin`, `experienceMax`, `appliedFrom`, and `appliedTo` bounds. Dates are `YYYY-MM-DD` in Asia/Aden. Reject inverted ranges. Null experience is outside numeric ranges. Normalize query and indexed text for Arabic, Latin, and phone matching while preserving source text in responses.
- A candidate list row represents one distinct person. Select the latest owned application at or before `asOf` by submission instant descending and application ID ascending. Use its linked resume for analysis status and extraction even if another resume completed earlier. Bind the candidate `viewToken` to the authorized cohort and sort order across all pages. Resolve neighbors from that view in the profile response. If the view is absent or expired, return the profile with canonical ID-order neighbors and indicate `navigation.source: 'default'`.
- `CandidateRow.education` contains the highest supplied education qualification. Specialization comes from the same entry. Use the degree-level ordering in [ARCHITECTURE.md](ARCHITECTURE.md). Keep source text available for display.
- AI tasks default to `sort=queuedAt&direction=desc`. Allow sort by `id`, `candidateName`, `status`, `provider`, `attempts`, `queuedAt`, `startedAt`, `finishedAt`, and `retryAt`. Search task ID, resume ID, source candidate name, provider, and model. `provider=unassigned` matches null. Summaries count each authorized task once by current status and assigned provider, independently of list filters. The client can poll the visible monitor every 30 or 60 seconds when opted in. Honor `Retry-After` and stop polling on sign-out or loss of access.
- `Overview` contains `asOf`, `reportingTimeZone`, `range`, `bucketDays`, `totalCandidates`, `newApplications`, `analyzedResumes`, `awaitingResumes`, `activity: { date, count }[]`, `fields: { field, count }[]`, `statusCounts`, and up to six `recent` application rows. Each recent row contains `{ candidateId, candidateName, candidateLanguage, applicationId, submittedAt, preferredField, resumeId, resumeLanguage, currentTitle, analysisStatus }`. Only the candidate ID, name, application ID, and submission instant are required to be non-null. Follow the existing Asia/Aden period and unique-entity counting rules in [ARCHITECTURE.md](ARCHITECTURE.md). Return day buckets as `YYYY-MM-DD`, task counts across the full authorized queue, and use an empty activity series when the range contains no data.

## Response models

Validate DTOs with Zod at the adapter boundary. IDs are stable opaque strings with distinct candidate, application, resume, and task identities. Instants are ISO 8601 with a timezone. Text is plain text with source language retained. Unknown or missing values are `null`. Use empty arrays for confirmed absence. Keep source language optional when unknown.

| Model | Fields |
| --- | --- |
| `CandidateRow` | `id`, `name`, `language`, `currentTitle`, `preferredField`, `yearsOfExperience`, `education`, `specialization`, `city`, `email`, `phone`, `country`, `nationality`, `skills: string[] \| null`, `applicationCount`, `latestApplicationId`, `resumeId`, `appliedAt`, `analysisStatus`. ID, name and count are non-null. |
| `CandidateDetail` | `candidate: { id, language, submitted: { name, email, phone, city, country, nationality } }`, `applications: ApplicationSummary[]`, `selectedApplicationId: string \| null`, `extraction: Extraction \| null`, `analysis: TaskDetail \| null`, `navigation: { previousId: string \| null, nextId: string \| null, source: 'view' \| 'default' }`. Use the requested owned application or the latest owned one if the ID is absent or invalid. |
| `ApplicationSummary` | `id`, `candidateId`, `submittedAt`, `preferredField: string \| null`, `status: 'received' \| 'underReview' \| 'closed' \| null`, `resume: ResumeMetadata \| null`. |
| `ResumeMetadata` | `id`, `fileName`, `language: 'ar' \| 'en' \| null`, `status`, `provider`, `analyzedAt: string \| null`, `contentAvailable: boolean`. Keep storage references private. |
| `Extraction` | `resumeId`, `language`, and nullable `currentTitle`, `yearsOfExperience`, `summary`, `experience`, `education`, `skills`, `certifications`, and `languages`. Use the field names in `src/domain/recruitment.ts` for nested source records. Keep date precision, provenance, and nullable proficiency. |
| `TaskRow` | `id`, `resumeId`, `candidateId`, `candidateName`, `candidateLanguage`, `applicationId`, `status`, `provider`, `attempts: integer >= 0`, `queuedAt`, `startedAt`, `finishedAt`, `retryAt`. Relationship fields can be null for unmapped records. The latter three timestamps are nullable. |
| `TaskDetail` | `TaskRow` with `model: string \| null` and `lastErrorCode: SafeIssueCode \| null`. The profile's task summary refers to the most recently queued task for the selected resume. |

Status codes are `pending`, `processing`, `completed`, `retrying`, and `failed`. Providers are `gemini`, `nvidia`, or null. `statusCounts` includes all five codes, including zero counts. `providerCounts` includes `gemini`, `nvidia`, and `unassigned`. Map provider diagnostic data to an allowlist such as `PROVIDER_TIMEOUT`, `DOCUMENT_UNREADABLE`, or `UNKNOWN_PROCESSING_ISSUE` after agreeing the complete mapping. Keep client copy localized.

## Mutations and error contracts

Retries apply only to failed tasks. Authorize the Admin, validate the current state and linked resume, and schedule one retry atomically. Return the original outcome for a repeated idempotency key scoped to the principal and task. Return `409` if the current state is ineligible or a key conflicts. Preserve history and increment attempt count only when a worker starts another attempt. Audit actor ID, task ID, time and outcome. The frontend invalidates task, candidate and overview queries after acceptance.

Errors use `{ schemaVersion: 1, error: { code: string, requestId: string, fields?: { field: string, code: string }[] } }`. The UI maps known codes to localized messages and falls back to a generic error with the request ID. Omit input values, stack traces, provider payloads and file references. Offer manual retry for transient reads. Do not automatically retry mutations without an idempotency key.

| Status | Codes and client behavior |
| --- | --- |
| `400` | `INVALID_REQUEST`. Show field-level feedback for invalid filters, dates or paging values. |
| `401` | `INVALID_CREDENTIALS` or `SESSION_EXPIRED`. Show the sign-in form and clear authenticated state on expiry. |
| `403` | `FORBIDDEN` or `CSRF_INVALID`. Hide the restricted action and recover session state when appropriate. |
| `404` | `NOT_FOUND` or `PDF_UNAVAILABLE`. Use the localized missing state. |
| `409` | `TASK_NOT_RETRYABLE` or `IDEMPOTENCY_CONFLICT`. Refresh state before offering another action. |
| `429` | `RATE_LIMITED`. Respect `Retry-After`. |
| `500` / `503` | `INTERNAL_ERROR` / `TEMPORARILY_UNAVAILABLE`. Preserve the request ID, use backoff when permitted, and offer manual retry. |

## Protected PDF access

Resolve the file ID from the authorized resume and candidate relationship. Authorize every byte-range request. Return `Content-Type: application/pdf`, `Content-Disposition` with a sanitized filename and UTF-8 filename parameter, `Cache-Control: private, no-store`, and `X-Content-Type-Options: nosniff`. Support full `200` responses, single-range `206` with `Content-Range`, and `416` for unsatisfiable ranges. Validate content type and size at the document boundary and enforce an agreed upload and delivery limit. Audit viewing and download without logging document contents or storage URLs. Keep Google credentials and Drive references server-side.

The UI should stream the same-origin authorized URL to PDF.js with cancellation and use attachment disposition on explicit download. If the first API increment uses Blob reads, validate the response, cap size, and revoke the object URL on replacement, failure, or unmount. Keep annotation actions and XFA disabled in the viewer.

## Integration acceptance

1. Map stable identities, application ownership, latest-resume selection, status codes, provider fields, timestamps, provenance and null/empty semantics against a redacted schema export.
2. Split the fixture snapshot contract into endpoint-specific query adapters. Validate DTOs and cache by principal, workspace, and normalized request parameters. Preserve 401 recovery and localized empty/error states.
3. Test session lifecycle, CSRF, cross-workspace and HR/Admin authorization, idempotency and concurrent retries, PDF range and attachment responses, and candidate navigation across page boundaries.
4. Add server-owned audit and retention policy, operational rate limits, and production CSP, HSTS, and cache headers before exposing real applicants. Verify the connected build excludes demo source data and local role controls.
