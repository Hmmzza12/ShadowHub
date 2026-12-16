export interface Env {
  DB: D1Database
  OBJECTS: R2Bucket
  CLOUD_ENVIRONMENT?: string
  AUTH_PROVIDER?: string
  SUPABASE_URL?: string
  SUPABASE_PROJECT_REF?: string
  SUPABASE_JWT_ISSUER?: string
  SUPABASE_JWT_AUDIENCE?: string
  SUPABASE_PUBLISHABLE_KEY?: string
  SUPABASE_SECRET_KEY?: string
  SUPABASE_MANUAL_LINKING?: string
  // Secret. Our own Steam Web API key, for public achievement lists only (src/achievements.ts).
  STEAM_WEB_API_KEY?: string
  PADDLE_ENVIRONMENT?: string
  PADDLE_API_BASE?: string
  PADDLE_API_KEY?: string
  PADDLE_CLIENT_TOKEN?: string
  PADDLE_WEBHOOK_SECRET?: string
  PADDLE_CLOUD_MONTHLY_PRICE_ID?: string
  PADDLE_CLOUD_YEARLY_PRICE_ID?: string
  PADDLE_PLUS_MONTHLY_PRICE_ID?: string
  PADDLE_PLUS_YEARLY_PRICE_ID?: string
  PADDLE_PRODUCT_ID?: string
  PADDLE_CHECKOUT_URL?: string
  PADDLE_CLOUD_QUOTA_BYTES?: string
  PADDLE_PLUS_QUOTA_BYTES?: string
  PADDLE_CLOUD_DEVICE_LIMIT?: string
  PADDLE_PLUS_DEVICE_LIMIT?: string
  PADDLE_CLOUD_HISTORY_DAYS?: string
  PADDLE_PLUS_HISTORY_DAYS?: string
  PADDLE_GRACE_DAYS?: string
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
  // Paid tier and its limits, projected from the current verified subscription.
  tier: 'free_account' | 'cloud' | 'plus'
  device_limit: number
  history_days: number
  // Snapshots created before this time are kept after a downgrade until trimmed.
  history_protect_before: number
  // Derived by src/entitlement.ts from account_grants; the database triggers read them.
  grant_until: number
  grant_quota_bytes: number
  grant_settled_at: number
  // Set on the effective account (never stored): a granted plan is in force.
  granted?: boolean
  grant_ends_at?: number | null
}

export interface Actor {
  account: Account
  device: string
  tokenHash: string
}

// Production adapters must validate provider-issued proofs, not desktop flags.
export interface IdentityProvider {
  verify(proof: string): Promise<IdentitySubject>
}

export interface IdentitySubject {
  provider: string
  issuer: string
  subject: string
  email: string | null
  emailVerified: boolean
  displayName: string | null
  assurance: 'aal1' | 'aal2'
  sessionId: string
  authenticatedAt: number
  expiresAt: number
  methods: string[]
  mfaEnrolled: boolean
}

export interface EntitlementEvent {
  id: string
  account: string
  version: number
  state: Account['entitlement']
  periodEnd: number
  quota: number
  graceDays: number
  tier?: 'cloud' | 'plus'
  deviceLimit?: number
  historyDays?: number
}

export interface BillingProvider<T = EntitlementEvent> {
  verify(request: Request): Promise<T>
}
