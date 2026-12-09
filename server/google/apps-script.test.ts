import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { appsScriptUrl, loadConfig } from '../config'
import { actions, AppsScriptClient } from './apps-script'

const target = new URL('https://script.google.com/macros/s/synthetic-deployment/exec')
const secret = 'synthetic-transport-test-only'
const schema = z.object({ total: z.int() })
const signal = new AbortController().signal
const good = () => Response.json({ success: true, data: { total: 18 } })

describe('Apps Script transport', () => {
  it.each([302, 303])('sends a fresh GET on an approved %s redirect', async (status) => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status, headers: { Location: 'https://script.googleusercontent.com/macros/echo?test=opaque' } }))
      .mockImplementationOnce(async () => good())
    const client = new AppsScriptClient(target, secret, request)
    await expect(client.data(actions.overview, {}, schema, signal)).resolves.toEqual({ total: 18 })
    const [initial, redirected] = request.mock.calls
    expect(initial?.[0]).toBe(target.href)
    expect(initial?.[1]).toMatchObject({ method: 'POST', redirect: 'manual' })
    expect(JSON.parse(String(initial?.[1]?.body))).toEqual({ action: actions.overview, api_secret: secret, params: {} })
    expect(redirected?.[1]).toMatchObject({ method: 'GET', redirect: 'error', headers: { Accept: 'application/json' } })
    expect(redirected?.[1]?.body).toBeUndefined()
  })

  it.each([
    ['https://example.test/macros/echo', 302],
    ['https://script.googleusercontent.com/other', 303],
    ['https://user@script.googleusercontent.com/macros/echo', 302],
    ['https://script.googleusercontent.com/macros/echo', 307],
  ])('rejects an unsafe redirect in one request', async (location, status) => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status, headers: { Location: location } }))
    await expect(new AppsScriptClient(target, secret, request).data(actions.overview, {}, schema, signal)).rejects.toMatchObject({ status: 502 })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('bounds response bytes even when Content-Length is absent', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(good())
    const client = new AppsScriptClient(target, secret, request, 1000, 20)
    await expect(client.data(actions.overview, {}, schema, signal)).rejects.toMatchObject({ code: 'INVALID_UPSTREAM_RESPONSE' })
  })

  it('bounds a stalled request', async () => {
    const request: typeof fetch = async (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    })
    await expect(new AppsScriptClient(target, secret, request, 10).data(actions.overview, {}, schema, signal))
      .rejects.toMatchObject({ status: 504, code: 'UPSTREAM_TIMEOUT' })
  })

  it('validates the separate upstream health shape', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      success: true, service: 'synthetic', version: '1', status: 'ok', timestamp: '2026-12-09T00:00:00Z',
    }))
    await expect(new AppsScriptClient(target, secret, request).health(signal)).resolves.toMatchObject({ status: 'ok' })
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body)).action).toBe(actions.health)
  })
})

describe('environment', () => {
  it('requires Google configuration only in Google mode', () => {
    expect(loadConfig({})).toEqual({ source: 'mock', port: 3000, production: false, syntheticApi: false })
    expect(loadConfig({ PORT: '10000', NODE_ENV: 'production' })).toMatchObject({ port: 10000, production: true })
    expect(() => loadConfig({ PORT: '0' })).toThrow('Invalid gateway environment')
    expect(() => loadConfig({ DASHBOARD_DATA_SOURCE: 'google' })).toThrow('Google mode requires')
  })
  it.each([
    'https://script.googleusercontent.com/macros/echo',
    'https://script.google.com/macros/s/synthetic/exec?query=1',
    'http://script.google.com/macros/s/synthetic/exec',
    'https://script.google.com.evil.test/macros/s/synthetic/exec',
    'https://script.google.com/macros/s/synthetic/dev',
  ])('rejects a non-canonical deployment URL', (url) => {
    expect(() => appsScriptUrl(url)).toThrow()
  })
})
