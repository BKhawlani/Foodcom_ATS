import { once } from 'node:events'
import type { Server } from 'node:http'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { createApp } from '../../server/app'
import { hashPassword } from '../../server/password.mjs'
import { en } from '../../src/shared/i18n/messages'
import { adminFixture, googleFixture } from '../fixtures/google-provider'

test.skip(process.env.FOODCOM_GOOGLE_ADMIN_E2E !== '1', 'Run after the production build with the isolated Google fixture')

test('admin reads the Google gateway views and private PDF while using the same-origin production frontend', async ({ page }) => {
  test.setTimeout(55_000)
  let server: Server | undefined
  const origin = 'http://127.0.0.1:4341'
  const pdfPath = '/api/dashboard/resumes/resume-1-1/content'
  const fixture = googleFixture()
  try {
    const passwordHash = await hashPassword(adminFixture.password)
    server = createApp({
      ...fixture, distDirectory: resolve('dist'),
      admin: { email: adminFixture.email, passwordHash, origin, production: false, sessionSecret: 'ab'.repeat(32) },
    }).listen(4341, '127.0.0.1')
    await once(server, 'listening')
    await page.addInitScript(() => localStorage.setItem('foodcom.language', 'en'))
    await page.setViewportSize({ width: 1200, height: 840 })
    await page.goto(origin + '/candidates/candidate-1')
    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByRole('heading', { name: en.demoAccess })).toHaveCount(0)
    await page.getByLabel(en.email, { exact: true }).fill(adminFixture.email)
    await page.getByLabel(en.password, { exact: true }).fill(adminFixture.password)
    await page.getByRole('button', { name: en.login, exact: true }).click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(page.locator('.overview-metric')).toHaveCount(4)
    await expect(page.getByLabel(en.dateRange)).toHaveCount(0)
    expect(fixture.observed.appsScript[0]).toEqual({ action: 'dashboard_get_overview', params: {} })
    const nav = page.getByRole('navigation', { name: en.navigation })
    await nav.getByRole('link', { name: en.candidates }).click()
    await expect(page.getByRole('searchbox')).toHaveCount(0)

    // Probe the browser's native transport before adding any test relay.
    const native = await page.evaluate(async (path) => {
      const response = await fetch(path, { headers: { Range: 'bytes=0-9' } })
      return { status: response.status, length: (await response.arrayBuffer()).byteLength }
    }, pdfPath)
    if (native.status === 204 && native.length === 0) {
      test.info().annotations.push({ type: 'browser limitation', description: 'This browser harness substitutes empty 204 PDF replies. Rendering uses a loopback relay after a direct browser range probe.' })
      await page.route(`**${pdfPath}*`, async (route) => {
        const url = new URL(route.request().url())
        if (url.origin !== origin) { await route.abort(); return }
        const cookie = (await page.context().cookies()).find(({ name, domain }) =>
          name === 'foodcom.admin_session' && domain === '127.0.0.1')
        const range = route.request().headers().range
        const upstream = await fetch(url, { redirect: 'error', headers: {
          ...(cookie ? { Cookie: `${cookie.name}=${cookie.value}` } : {}), ...(range ? { Range: range } : {}),
        } })
        await route.fulfill({ status: upstream.status, headers: Object.fromEntries(upstream.headers), body: Buffer.from(await upstream.arrayBuffer()) })
      })
    } else {
      expect(native).toEqual({ status: 206, length: 10 })
    }
    expect(fixture.observed.drive).toContain('bytes=0-9')
    await page.getByRole('link', { name: 'Synthetic applicant', exact: true }).click()
    await expect(page.getByRole('table', { name: en.applicationHistory })).toBeVisible()
    await expect(page.locator('.pdf-paper[data-rendered="true"]')).toBeVisible({ timeout: 15_000 })
    await page.getByRole('button', { name: en.nextPage, exact: true }).click()
    await expect(page.locator('.pdf-page-count')).toContainText('2')
    const download = page.waitForEvent('download')
    await page.getByRole('link', { name: en.pdfDownload }).click()
    expect((await download).suggestedFilename()).toBe('synthetic-resume.pdf')
    await nav.getByRole('link', { name: en.monitor }).click()
    await expect(page.getByRole('searchbox')).toHaveCount(0)
    await page.getByRole('button', { name: 'Details for task-1' }).click()
    await expect(page.getByRole('dialog', { name: en.analysisDetails }).getByText(en.statusFailed, { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: en.queueRetryAction })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: en.signOut, exact: true }).click()
    await expect(page).toHaveURL(/\/login$/)
    expect(await page.evaluate(async () => (await fetch('/api/dashboard/overview')).status)).toBe(401)
  } finally {
    if (server) {
      const running = server
      await new Promise<void>((resolve) => { running.close(() => resolve()); running.closeAllConnections() })
    }
  }
})
