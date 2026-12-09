export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code)
  }
}

export function invalidUpstream() {
  return new ApiError(502, 'INVALID_UPSTREAM_RESPONSE')
}

export function missingRecord() {
  return new ApiError(404, 'NOT_FOUND')
}
