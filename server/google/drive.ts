import { Readable } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { JWT } from 'google-auth-library'
import { ApiError } from '../errors'
import type { DriveIdentity } from '../drive-config'
import { maxPdfBytes } from '../storage'
import type { ResumeStorage } from '../storage'

type GetToken = (signal: AbortSignal) => Promise<string | null | undefined>

export function googleCredentials(credentials: DriveIdentity): GetToken {
  const auth = new JWT({ email: credentials.client_email, key: credentials.private_key, scopes: ['https://www.googleapis.com/auth/drive.readonly'] })
  return (signal) => new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return }
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    void auth.getAccessToken().then(({ token }) => resolve(token), reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

export function googleDrive(token: GetToken, request = fetch, timeoutMs = 20_000): ResumeStorage {
  return {
    async open(resume, range, signal) {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(resume.storageKey) || resume.fileSize > maxPdfBytes || resume.fileSize < 1) {
        throw new ApiError(502, 'INVALID_PDF_RESPONSE')
      }
      const timeout = AbortSignal.timeout(timeoutMs)
      const combined = AbortSignal.any([signal, timeout])
      try {
        const access = await token(combined)
        if (!access) throw new ApiError(503, 'PDF_STORAGE_UNAVAILABLE')
        const headers = new Headers({ Authorization: `Bearer ${access}`, Accept: 'application/pdf', 'Accept-Encoding': 'identity' })
        if (range) headers.set('Range', `bytes=${range.start}-${range.end}`)
        const response = await request(`https://www.googleapis.com/drive/v3/files/${resume.storageKey}?alt=media&supportsAllDrives=true`, {
          headers, signal: combined, redirect: 'error',
        })
        if (response.status === 404) {
          await response.body?.cancel()
          throw new ApiError(404, 'PDF_UNAVAILABLE')
        }
        const expectedLength = range ? range.end - range.start + 1 : resume.fileSize
        const length = response.headers.get('content-length')
        const contentRange = response.headers.get('content-range')
        if (!response.body || response.status !== (range ? 206 : 200) ||
            response.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/pdf' ||
            (length !== null && length !== String(expectedLength)) ||
            (range ? contentRange !== `bytes ${range.start}-${range.end}/${resume.fileSize}` : contentRange !== null)) {
          await response.body?.cancel()
          throw new ApiError(502, 'INVALID_PDF_RESPONSE')
        }
        // Node fetch and fromWeb share the same WHATWG implementation. Their declarations differ on BYOB overloads.
        return Readable.fromWeb(response.body as unknown as NodeReadableStream<Uint8Array>, { signal: combined })
      } catch (error) {
        if (timeout.aborted) throw new ApiError(504, 'UPSTREAM_TIMEOUT')
        if (error instanceof ApiError) throw error
        throw new ApiError(502, 'PDF_STORAGE_UNAVAILABLE')
      }
    },
  }
}
