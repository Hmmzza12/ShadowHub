import { useIsStudio } from '@/features/appearance/appearance-context'
import type { StoreItem } from '@/lib/store-ipc'
import { TvKeyboard } from './tv-keyboard'
import { StudioStoreRow } from './tv-store-studio'
import { StoreTile } from './tv-store-tile'
import './tv.css'
import './tv-store.css'

/**
 * Search on the TV Store: the on-screen keyboard over the Store, and Steam's own store search
 * (two letters or more) as Store cards. The cards act as they do in the lists: A opens the store's
 * page, Y wishlists. It is the Store's search; the library's stays on the other tabs.
 */
export function TvStoreSearch({
  term,
  onTerm,
  active,
  pending,
  failed,
  items,
  card,
}: {
  term: string
  onTerm: (value: string) => void
  /** Steam has been asked for the settled term. */
  active: boolean
  pending: boolean
  failed: boolean
  items: StoreItem[]
  /** Aurora's softer keyboard card. */
  card: boolean
}) {
  const typed = term.trim()
  const studio = useIsStudio()
  return (
    <div
      className={
        card
          ? 'tv-store-search tv-search tv-search--card'
          : 'tv-store-search tv-search'
      }
      role="region"
      aria-label="Search the Store"
    >
      <div className="tv-search__keyboard">
        <TvKeyboard
          value={term}
          onChange={onTerm}
          label="Search the Store"
          onDone={() =>
            document
              .querySelector<HTMLElement>('.tv-store-search [data-store-key]')
              ?.focus()
          }
        />
      </div>
      <div className="tv-search__results" aria-live="polite">
        {typed.length < 2 ? (
          <p className="tv-search__summary">
            Type two letters or more to search Steam’s store.
          </p>
        ) : failed ? (
          <p className="tv-search__summary" role="status">
            Steam can’t be reached right now.
          </p>
        ) : pending || !active ? (
          <p className="tv-search__summary" role="status">
            Searching Steam…
          </p>
        ) : items.length === 0 ? (
          <p className="tv-search__summary">No games match “{typed}”.</p>
        ) : (
          <>
            <p className="tv-search__summary">
              {items.length} {items.length === 1 ? 'game' : 'games'} on Steam
            </p>
            <div
              className={
                studio ? 'tv-store-search__rows' : 'tv-store-search__grid'
              }
              role="list"
              aria-label="Games"
            >
              {items.map((item, index) => (
                <div key={item.externalId} role="listitem">
                  {studio ? (
                    <StudioStoreRow item={item} index={index} first={false} />
                  ) : (
                    <StoreTile item={item} first={false} />
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
