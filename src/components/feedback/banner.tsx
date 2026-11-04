import { cn } from '@/lib/utils'
import {
  banners as appBanners,
  useBanner,
  type BannerInput,
  type BannerKind,
  type BannerStore,
} from '@/features/feedback/banners'
import { Button } from './button'
import './feedback.css'

const look: Record<BannerKind, { tone: string; dot: string }> = {
  problem: { tone: 'sh-banner--problem', dot: 'sh-dot--problems' },
  offline: { tone: 'sh-banner--warning', dot: 'sh-dot--warning' },
  quota: { tone: 'sh-banner--warning', dot: 'sh-dot--warning' },
  update: { tone: 'sh-banner--info', dot: 'sh-dot--accent' },
}

/** One banner, as drawn in Batch B. Amber explains, problems name what still works. */
export function BannerView({ banner }: { banner: BannerInput }) {
  const { tone, dot } = look[banner.kind]
  return (
    <div className={cn('sh-banner', tone)}>
      <span className={cn('sh-dot', dot)} aria-hidden="true" />
      <span>
        <b>{banner.title}</b>
        {banner.detail
          ? banner.kind === 'problem'
            ? ` ${banner.detail}`
            : ` · ${banner.detail}`
          : null}
      </span>
      {banner.actions?.length ? (
        <span className="sh-banner__actions">
          {banner.actions.map((action) => (
            <Button
              key={action.label}
              variant={
                action.primary
                  ? 'primary'
                  : banner.kind === 'problem' &&
                      action === banner.actions!.at(-1)
                    ? 'secondary'
                    : 'ghost'
              }
              onClick={action.run}
            >
              {action.label}
            </Button>
          ))}
        </span>
      ) : null}
    </div>
  )
}

/** The banner slot under the title bar: shows the one banner that wins by priority. */
export function BannerArea({ store = appBanners }: { store?: BannerStore }) {
  const banner = useBanner(store)
  if (!banner) return null
  return (
    <section className="sh-banner-area" aria-label="Notice">
      <BannerView banner={banner} />
    </section>
  )
}
