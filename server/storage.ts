import type { Readable } from 'node:stream'
import { Transform } from 'node:stream'
import { ApiError } from './errors'
import type { ResolvedResume } from './repository'

export const maxPdfBytes = 5_000_000
export interface ByteRange { start: number; end: number }
export interface ResumeStorage {
  open(resume: ResolvedResume, range: ByteRange | undefined, signal: AbortSignal): Promise<Readable>
}

export function parseRange(value: string | undefined, size: number): ByteRange | undefined {
  if (value === undefined) return undefined
  const match = /^bytes=(\d{0,16})-(\d{0,16})$/.exec(value)
  const start = match?.[1]
  const end = match?.[2]
  const invalid = () => new ApiError(416, 'INVALID_RANGE')
  if (!match || (!start && !end)) throw invalid()
  if (!start) {
    const suffix = Number(end)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) throw invalid()
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const first = Number(start)
  const last = end ? Number(end) : size - 1
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first >= size || last < first) throw invalid()
  return { start: first, end: Math.min(last, size - 1) }
}

export function disposition(fileName: string, mode: 'inline' | 'attachment') {
  const clean = fileName.replace(/[\x00-\x1f\x7f/\\\p{Cf}]/gu, '_').trim()
  const stem = clean.replace(/\.pdf$/i, '').slice(0, 150) || 'resume'
  const name = `${stem}.pdf`.replace(/[\uD800-\uDFFF]/gu, '_')
  const ascii = name.replace(/[^A-Za-z0-9 ._-]/g, '_')
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${mode}; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

export function exactBytes(length: number) {
  let count = 0
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      count += chunk.length
      if (count > length) callback(new ApiError(502, 'INVALID_PDF_RESPONSE'))
      else callback(null, chunk)
    },
    flush(callback) {
      callback(count === length ? null : new ApiError(502, 'INVALID_PDF_RESPONSE'))
    },
  })
}
