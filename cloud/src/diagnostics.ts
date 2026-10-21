// Worker log lines carry only fixed vocabulary: never tokens, emails, URLs,
// bodies, headers or identifiers. Unknown values collapse to a fixed label.
export const UNAVAILABLE_CATEGORIES = [
  'jwks_status',
  'jwks_timeout',
  'jwks_abort',
  'jwks_fetch_error',
  'user_status',
  'user_timeout',
  'user_abort',
  'user_fetch_error',
  'timeout',
  'abort',
  'type_error',
] as const
export type UnavailableCategory = (typeof UNAVAILABLE_CATEGORIES)[number]
export interface UnavailableDetail {
  category: UnavailableCategory
  status?: number
  duration_ms?: number
}

const ROUTES = [
  '/v1/login',
  '/v1/auth/security/check',
  '/v1/auth/security/refresh',
  '/v1/key',
  '/v1/account/delete',
  '/v1/session/revoke-all',
]
export function routeLabel(path: string): string {
  if (ROUTES.includes(path)) return path
  if (/^\/v1\/devices\/[^/]+\/revoke$/.test(path))
    return '/v1/devices/:id/revoke'
  return 'other'
}

export function identityUnavailable(
  path: string,
  detail: Partial<UnavailableDetail> | undefined,
  log: (entry: Record<string, string | number>) => void = console.warn,
): void {
  const entry: Record<string, string | number> = {
    event: 'identity_unavailable',
    route: routeLabel(path),
    category: knownCategory(detail?.category),
  }
  const status = detail?.status
  if (Number.isInteger(status) && status! >= 100 && status! <= 599)
    entry.status = status!
  addDuration(entry, detail?.duration_ms)
  log(entry)
}

// A provider fetch (JWKS or /user) that failed once and recovered on its single retry.
export function retryRecovered(
  step: unknown,
  category: unknown,
  durationMs: unknown,
  log: (entry: Record<string, string | number>) => void = console.warn,
): void {
  const entry: Record<string, string | number> = {
    event: step === 'user' ? 'identity_user_retry' : 'identity_jwks_retry',
    category: knownCategory(category),
  }
  addDuration(entry, durationMs)
  log(entry)
}

function knownCategory(category: unknown): string {
  return UNAVAILABLE_CATEGORIES.includes(category as UnavailableCategory)
    ? (category as string)
    : 'unspecified'
}
function addDuration(
  entry: Record<string, string | number>,
  duration: unknown,
): void {
  if (
    Number.isInteger(duration) &&
    (duration as number) >= 0 &&
    (duration as number) <= 600_000
  )
    entry.duration_ms = duration as number
}
