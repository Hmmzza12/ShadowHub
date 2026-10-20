import { identityUnavailable, type UnavailableDetail } from './diagnostics.ts'

export const MAX_OBJECT = 4_198_400
export class Fault extends Error {
  readonly code: string
  readonly status: number
  readonly detail?: UnavailableDetail
  constructor(code: string, status = 400, detail?: UnavailableDetail) {
    super(code)
    this.code = code
    this.status = status
    this.detail = detail
  }
}

export function requireValue(
  condition: unknown,
  code = 'invalid_request',
  status = 400,
): asserts condition {
  if (!condition) throw new Fault(code, status)
}

export function id(value: unknown): string {
  requireValue(
    typeof value === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        value,
      ),
    'invalid_id',
  )
  return value
}

export function digest(value: unknown): string {
  requireValue(
    typeof value === 'string' && /^[0-9a-f]{64}$/.test(value),
    'invalid_digest',
  )
  return value
}

export function integer(value: unknown, min: number, max: number): number {
  requireValue(
    Number.isSafeInteger(value) &&
      (value as number) >= min &&
      (value as number) <= max,
  )
  return value as number
}

export function label(value: unknown, max: number): string {
  requireValue(
    typeof value === 'string' &&
      value.trim().length > 0 &&
      value.length <= max &&
      !/[\x00-\x1f\x7f]/.test(value),
  )
  return value
}

export async function bytes(
  request: Request,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const declared = request.headers.get('content-length')
  if (declared !== null)
    requireValue(
      /^\d+$/.test(declared) && Number(declared) <= limit,
      'too_large',
      413,
    )
  const reader = request.body?.getReader()
  requireValue(reader, 'missing_body')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      size += next.value.byteLength
      requireValue(size <= limit, 'too_large', 413)
      chunks.push(next.value)
    }
  } finally {
    await reader.cancel()
  }
  const result = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.length
  }
  return result
}

export async function json(request: Request): Promise<Record<string, unknown>> {
  let value: unknown
  try {
    value = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        await bytes(request, 524_288),
      ),
    )
  } catch (e) {
    if (e instanceof Fault) throw e
    throw new Fault('invalid_json')
  }
  requireValue(value && typeof value === 'object' && !Array.isArray(value))
  return value as Record<string, unknown>
}

export async function hash(
  value: string | Uint8Array<ArrayBuffer>,
): Promise<string> {
  const result = await crypto.subtle.digest(
    'SHA-256',
    typeof value === 'string' ? new TextEncoder().encode(value) : value,
  )
  return [...new Uint8Array(result)]
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('')
}

export function secret(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))]
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('')
}

export function reply(value: unknown, status = 200): Response {
  return Response.json(value, {
    status,
    headers: {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

export async function safe(
  action: () => Promise<Response>,
  path?: string,
): Promise<Response> {
  try {
    return await action()
  } catch (error) {
    if (error instanceof Fault) {
      if (error.code === 'identity_unavailable' && path !== undefined)
        identityUnavailable(path, error.detail)
      return reply({ error: error.code }, error.status)
    }
    // Never expose provider errors, SQL values, requests, tokens, or payloads.
    const message = error instanceof Error ? error.message : ''
    if (message.includes('cloud_head_changed'))
      return reply({ error: 'head_changed' }, 409)
    if (message.includes('cloud_quota_or_account'))
      return reply({ error: 'quota_or_entitlement' }, 409)
    if (message.includes('cloud_object_not_ready'))
      return reply({ error: 'object_not_ready' }, 409)
    if (message.includes('cloud_parent_missing'))
      return reply({ error: 'parent_missing' }, 409)
    if (message.includes('cloud_revoked'))
      return reply({ error: 'revoked' }, 403)
    return reply({ error: 'service_unavailable' }, 503)
  }
}
