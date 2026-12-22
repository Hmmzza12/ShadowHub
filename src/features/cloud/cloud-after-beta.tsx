import { SettingsSection } from '@/features/settings/settings-controls'
import { cn } from '@/lib/utils'

/** The friends' beta has no Cloud: sign-up, plans and billing say so, and nothing is called. */
export function CloudAfterBeta({ what }: { what: string }) {
  return (
    <SettingsSection title="Cloud arrives after the beta">
      <p className="sh-set-note">
        {what} Everything on this PC works now and stays free: your library, TV
        mode, playtime and save backups on this PC.
      </p>
    </SettingsSection>
  )
}

/** The plans, shown in the beta with Cloud marked "after the beta". Prices come only from Paddle: until then every card says "Price at launch", never a number. */
const PRICE_LATER = 'Price at launch'

const BETA_PLANS = [
  {
    id: 'free',
    name: 'Free',
    line: 'Everything on your PC',
    price: PRICE_LATER,
    features: [
      'Every store in one library',
      'Shadow Mode and all themes',
      'Local save backups',
    ],
  },
  {
    id: 'cloud',
    name: 'Cloud',
    line: 'Saves and library on your PCs',
    price: PRICE_LATER,
    features: [
      '10 GB encrypted save storage',
      'Saves and library on up to 2 PCs',
      'Restore from the Cloud on either PC',
    ],
  },
  {
    id: 'plus',
    name: 'Cloud Plus',
    line: 'More room and history',
    price: PRICE_LATER,
    features: [
      '25 GB encrypted save storage',
      'Up to 5 PCs',
      'Restore points: any date',
      'Plus badge',
    ],
  },
] as const

/** Display only: nothing here signs in, subscribes or reaches a billing service. */
export function BetaPlans() {
  return (
    <ul className="sh-plans sh-plans--beta" aria-label="Plans">
      {BETA_PLANS.map((plan) => (
        <li
          key={plan.id}
          className={cn('sh-pc', plan.id === 'cloud' && 'sh-pc--on')}
        >
          <span className="sh-pc__n">
            {plan.name}
            <span className="sh-pc__sub">{plan.line}</span>
          </span>
          <span className="sh-pc__p">{plan.price}</span>
          <span className="sh-pc__a">
            {plan.id === 'free' ? (
              <span className="sh-pc__current">Current plan</span>
            ) : (
              <button
                type="button"
                className="sh-pc__soon"
                aria-disabled="true"
                onClick={(event) => event.preventDefault()}
              >
                Coming after the beta
              </button>
            )}
          </span>
          <ul>
            {plan.features.map((feature) => (
              <li key={feature}>
                <b aria-hidden="true">✓</b>
                {feature}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  )
}
