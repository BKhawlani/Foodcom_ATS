import { expect, test } from '@playwright/test'
import { ar, en } from '../../src/shared/i18n/messages'
import { signIn } from './demo-login'

test.skip(process.env.FOODCOM_SYNTHETIC_API_E2E !== '1', 'Requires the production server with synthetic API enabled')

test.beforeEach(async ({ page, baseURL }) => {
  if (process.env.FOODCOM_PDF_TEST_RELAY !== '1' || !baseURL) return
  const allowed = new URL(baseURL)
  if (allowed.hostname !== '127.0.0.1') throw new Error('The PDF test relay is restricted to loopback')
  // Some browser test environments replace PDF responses with 204. Relay the actual
  // Express reply using the browser's own demo cookie and range, without stubbing bytes.
  await page.route('**/api/dashboard/resumes/**/content*', async (route) => {
    const address = new URL(route.request().url())
    if (address.origin !== allowed.origin) { await route.abort(); return }
    const cookie = (await page.context().cookies()).find(({ name, domain }) =>
      name === 'foodcom.synthetic_api' && domain.replace(/^\./, '') === allowed.hostname)
    const range = route.request().headers().range
    const response = await fetch(address, { redirect: 'error', headers: {
      ...(cookie ? { Cookie: `${cookie.name}=${cookie.value}` } : {}),
      ...(range ? { Range: range } : {}),
    } })
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) })
  })
})

test('synthetic API workspace reads each page from Express and streams protected PDFs', async ({ page }) => {
  test.setTimeout(70_000)
  await page.addInitScript(() => localStorage.setItem('foodcom.language', 'en'))
  await page.setViewportSize({ width: 1280, height: 900 })
  const isApi = (url: string, endpoint: string) => new URL(url).pathname === '/api/dashboard/' + endpoint
  const overviewResponse = page.waitForResponse((response) => isApi(response.url(), 'overview') && response.ok())
  await signIn(page, 'en')
  await overviewResponse
  await expect(page.getByRole('heading', { name: en.overview, exact: true })).toBeVisible()
  const range = page.waitForResponse((response) => isApi(response.url(), 'overview') && new URL(response.url()).searchParams.get('range') === '7')
  await page.getByLabel(en.dateRange).selectOption('7')
  expect((await range).status()).toBe(200)
  expect(await page.evaluate(() => localStorage.getItem('foodcom.demoSession') ?? sessionStorage.getItem('foodcom.demoSession'))).toBeNull()

  const candidates = page.waitForResponse((response) => isApi(response.url(), 'candidates') && response.ok())
  await page.getByRole('navigation', { name: en.navigation }).getByRole('link', { name: en.candidates }).click()
  await candidates
  await expect(page.getByRole('table', { name: en.candidates })).toBeVisible()
  const nextPage = page.waitForResponse((response) => isApi(response.url(), 'candidates') && new URL(response.url()).searchParams.get('page') === '2')
  await page.getByRole('button', { name: en.nextPage, exact: true }).click()
  expect((await nextPage).status()).toBe(200)
  const search = page.waitForResponse((response) => isApi(response.url(), 'candidates') && new URL(response.url()).searchParams.get('q') === 'Nadia')
  await page.getByRole('searchbox').fill('Nadia')
  expect((await search).status()).toBe(200)
  const profile = page.waitForResponse((response) => isApi(response.url(), 'candidates/candidate-2') && response.ok())
  await page.getByRole('link', { name: 'Nadia Karim', exact: true }).click()
  await profile
  await expect(page.getByRole('table', { name: en.applicationHistory })).toBeVisible()
  await expect(page.locator('.pdf-paper[data-rendered="true"]')).toBeVisible()
  const historical = page.waitForResponse((response) => isApi(response.url(), 'candidates/candidate-2')
    && new URL(response.url()).searchParams.has('applicationId') && response.ok())
  await page.getByLabel(en.selectedApplication).selectOption({ index: 1 })
  await historical
  await expect(page.locator('.pdf-paper[data-rendered="true"]')).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  const pdfRequests: string[] = []
  page.on('request', (request) => {
    if (isApi(request.url(), 'resumes/resume-1-1/content')) pdfRequests.push(request.url())
  })
  await page.goto('/candidates/candidate-1')
  await expect(page.getByRole('tab', { name: en.candidateInformation })).toHaveAttribute('aria-selected', 'true')
  expect(pdfRequests).toEqual([])
  const partial = page.waitForResponse((response) => isApi(response.url(), 'resumes/resume-1-1/content') && response.status() === 206)
  await page.getByRole('tab', { name: en.originalResume }).click()
  expect((await partial).request().headers().range).toMatch(/^bytes=/)
  await expect(page.locator('.pdf-paper[data-rendered="true"]')).toBeVisible()
  await page.getByRole('button', { name: en.nextPage, exact: true }).click()
  await expect(page.locator('.pdf-page-count')).toContainText('2')
  await page.getByRole('button', { name: en.pdfZoomIn, exact: true }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: en.pdfDownload }).click()
  expect((await download).suggestedFilename()).toBe('resume-1-1.pdf')

  await page.setViewportSize({ width: 1280, height: 900 })
  const tasks = page.waitForResponse((response) => isApi(response.url(), 'ai-tasks') && response.ok())
  await page.getByRole('navigation', { name: en.navigation }).getByRole('link', { name: en.monitor }).click()
  await tasks
  await expect.poll(() => page.workers().filter((worker) => worker.url().includes('pdf.worker')).length).toBe(0)
  const filtered = page.waitForResponse((response) => isApi(response.url(), 'ai-tasks') && new URL(response.url()).searchParams.get('status') === 'failed')
  await page.getByRole('combobox', { name: en.queueStatus, exact: true }).selectOption('failed')
  expect((await filtered).status()).toBe(200)
  const failedRow = page.getByRole('table', { name: en.queueTasks }).getByRole('row')
    .filter({ has: page.getByText(en.statusFailed, { exact: true }) }).first()
  await expect(failedRow).toBeVisible()
  const detail = page.waitForResponse((response) => new URL(response.url()).pathname.startsWith('/api/dashboard/ai-tasks/') && response.ok())
  await failedRow.getByRole('button', { name: /^Details for/ }).click()
  await detail
  const drawer = page.getByRole('dialog', { name: en.analysisDetails })
  await expect(drawer.getByText(en.statusFailed, { exact: true })).toBeVisible()
  await expect(drawer.getByRole('button', { name: en.queueRetryAction })).toHaveCount(0)
  await page.keyboard.press('Escape')
  const refresh = page.waitForResponse((response) => isApi(response.url(), 'ai-tasks') && response.ok())
  await page.getByRole('button', { name: en.queueRefresh }).click()
  await refresh
  const navigation = page.getByRole('navigation', { name: en.navigation })
  await navigation.getByRole('link', { name: en.settings }).click()
  await page.getByLabel(en.settingsRefresh).selectOption('30')
  await page.clock.install()
  await navigation.getByRole('link', { name: en.monitor }).click()
  await expect(page.getByRole('table', { name: en.queueTasks })).toBeVisible()
  const automatic = page.waitForResponse((response) => isApi(response.url(), 'ai-tasks') && response.ok())
  await page.clock.fastForward(31_000)
  await automatic
  await page.getByRole('button', { name: en.signOut, exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  expect(await page.evaluate(async () => (await fetch('/api/dashboard/overview')).status)).toBe(401)
})

test('Express failures stay visible and retries recover without a local data fallback', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('foodcom.language', 'ar'))
  await page.route('**/api/dashboard/overview?**', (route) => route.fulfill({ status: 503, json: { error: { code: 'UPSTREAM_UNAVAILABLE' } } }))
  await signIn(page, 'ar')
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await expect(page.getByRole('heading', { name: ar.dashboardError })).toBeVisible()
  await expect(page.locator('.overview-metric')).toHaveCount(0)
  await page.unroute('**/api/dashboard/overview?**')
  await page.getByRole('button', { name: ar.retry, exact: true }).click()
  await expect(page.locator('.overview-metric')).toHaveCount(4)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route('**/api/dashboard/resumes/resume-2-1/content', (route) =>
    route.fulfill({ status: 503, json: { error: { code: 'PDF_STORAGE_UNAVAILABLE' } } }), { times: 1 })
  await page.goto('/candidates/candidate-2')
  await page.getByRole('tab', { name: ar.originalResume }).click()
  await expect(page.getByRole('heading', { name: ar.pdfError })).toBeVisible()
  await page.getByRole('button', { name: ar.pdfRetry }).click()
  await expect(page.locator('.pdf-paper[data-rendered="true"]')).toBeVisible()
})
