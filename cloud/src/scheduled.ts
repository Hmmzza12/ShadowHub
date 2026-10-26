import { billingScheduled, scheduledBilling } from './billing/service.ts'
import type { Fetcher } from './billing/paddle.ts'
import { maintain } from './maintenance.ts'
import type { Env } from './types.ts'

// Each scheduled job runs on its own. A billing failure is logged as one fixed-field
// event and never stops maintenance; a maintenance failure still fails the run.
export async function scheduledJobs(
  env: Env,
  fetcher?: Fetcher,
  log?: (entry: Record<string, string>) => void,
): Promise<void> {
  if (env.PADDLE_ENVIRONMENT) {
    try {
      await scheduledBilling(env, fetcher)
      billingScheduled(null, log)
    } catch (error) {
      billingScheduled(error, log)
    }
  }
  await maintain(env)
}
