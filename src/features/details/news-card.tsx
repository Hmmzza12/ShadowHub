import { useState } from 'react'
import { addedByYou, storeLabel } from '@/components/library/game-text'
import { ago } from '@/features/shell/shell-data'
import { extrasIpc, type GameExtras, type LibraryItem } from '@/lib/ipc'
import { EmptyLine } from './details-cards'
import './details.css'

/**
 * News (D30): the game's own Steam announcements, newest first, opened in the browser. Other
 * stores and games without posts keep the empty card, which says why in one line.
 */
export function NewsCard({
  game,
  extras,
  compact = false,
}: {
  game: LibraryItem
  extras: GameExtras | undefined
  compact?: boolean
}) {
  const [error, setError] = useState<string | null>(null)
  const store = storeLabel(game) ?? 'this store'
  const steam =
    extras?.steam ??
    game.sources.some((source) => source.sourceTypeId === 'steam')
  const news = (extras?.news ?? []).slice(0, compact ? 3 : 10)
  return (
    <section
      className={compact ? 'sh-card sh-card--flat' : 'sh-card'}
      aria-label="News"
    >
      {compact ? null : <div className="sh-card__label">NEWS</div>}
      {news.length ? (
        <ul className="sh-news">
          {news.map((item) => (
            <li key={item.gid}>
              <button
                type="button"
                className="sh-news__item"
                onClick={() =>
                  extrasIpc
                    .openNews(game.id, item.gid)
                    .then(() => setError(null))
                    .catch((cause: unknown) =>
                      setError(
                        typeof cause === 'string'
                          ? cause
                          : 'That news post could not be opened.',
                      ),
                    )
                }
              >
                <span className="sh-news__title">
                  {item.title} <span aria-hidden="true">↗</span>
                </span>
                <span className="sh-news__meta">
                  Steam news · {ago(item.publishedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : addedByYou(game) ? (
        <EmptyLine
          title="No news for games added by you"
          text="News comes from a game’s store."
        />
      ) : steam ? (
        <EmptyLine
          title="No news yet"
          text="Steam news for this game shows here when there is some."
        />
      ) : (
        <EmptyLine
          title={`Not available for ${store} games yet`}
          text="News comes from the store, and this store doesn’t share any yet."
        />
      )}
      {error ? (
        <p className="sh-why" role="status">
          {error}
        </p>
      ) : null}
    </section>
  )
}
