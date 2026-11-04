import { storeLabel } from '@/components/library/game-text'
import type { LibraryItem } from '@/lib/ipc'
import { EmptyLine } from './details-cards'
import './details.css'

/**
 * News (D30) starts with Steam's own news for Steam games. Nothing is fetched yet, so the card
 * always shows its empty state and says why, in one line.
 */
export function NewsCard({
  game,
  compact = false,
}: {
  game: LibraryItem
  compact?: boolean
}) {
  const steam = game.sources.some((source) => source.sourceTypeId === 'steam')
  const store = storeLabel(game) ?? 'this store'
  return (
    <section
      className={compact ? 'sh-card sh-card--flat' : 'sh-card'}
      aria-label="News"
    >
      {compact ? null : <div className="sh-card__label">NEWS</div>}
      {steam ? (
        <EmptyLine
          title="No news yet"
          text="Steam news for this game will show here once SHADOW HUB fetches it."
        />
      ) : (
        <EmptyLine
          title={`Not available for ${store} games yet`}
          text="News comes from the store, and this store doesn’t share any yet."
        />
      )}
    </section>
  )
}
