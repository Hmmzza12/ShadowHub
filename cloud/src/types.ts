export interface Env {
  DB: D1Database
  OBJECTS: R2Bucket
}

export interface Account {
  id: string
  status: 'active' | 'deleting' | 'deleted' | 'suspended'
  wrapped_key: string | null
  entitlement:
    'free' | 'active' | 'cancelled' | 'grace' | 'expired' | 'suspended'
  period_end: number
  grace_days: number
  quota_bytes: number
  used_bytes: number
  keep_versions: number
}

export interface Actor {
  account: Account
  device: string
  tokenHash: string
}

// Production adapters must validate provider-issued proofs, not desktop flags.
export interface IdentityProvider {
  verify(proof: string): Promise<string>
}

export interface EntitlementEvent {
  id: string
  account: string
  version: number
  state: Account['entitlement']
  periodEnd: number
  quota: number
  graceDays: number
}

export interface BillingProvider {
  verify(request: Request): Promise<EntitlementEvent>
}
