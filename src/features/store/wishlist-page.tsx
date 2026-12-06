import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ArtFallback } from '@/components/library/game-art'
import { Button } from '@/components/feedback/button'
import {
  useIsAurora,
  useIsStudio,
} from '@/features/appearance/appearance-context'
import { CachedArtwork } from '@/features/library/cached-artwork'
import {
  formatPrice,
  formatWas,
  storeIpc,
  type WishlistEntry,
} from '@/lib/store-ipc'
import { useWishlist, useWishlistActions } from './store-data'
import './store.css'

type Sort = 'recent' | 'name' | 'price' | 'sale'
const SORTS: [Sort, string][] = [
  ['recent', 'Recently added'],
  ['name', 'A to Z'],
  ['price', 'Lowest price'],
  ['sale', 'Biggest discount'],
]

/** Unknown prices go last, never first and never as zero. */
function sorted(entries: WishlistEntry[], sort: Sort) {
  const list = [...entries]
  if (sort === 'name') list.sort((a, b) => a.title.localeCompare(b.title))
  else if (sort === 'price')
    list.sort(
      (a, b) =>
        (a.price?.current ?? Infinity) - (b.price?.current ?? Infinity) ||
        a.title.localeCompare(b.title),
    )
  else if (sort === 'sale')
    list.sort(
      (a, b) =>
        (b.price?.discountPercent ?? -1) - (a.price?.discountPercent ?? -1) ||
        a.title.localeCompare(b.title),
    )
  else list.sort((a, b) => b.addedAt - a.addedAt)
  return list
}

function viewInStore(entry: WishlistEntry) {
  void storeIpc.open('steam', entry.externalId, entry.title)
}

function PriceCell({ entry }: { entry: WishlistEntry }) {
  const price = entry.price
  if (!price)
    return (
      <span className="sh-wl-price sh-wl-price--none">See price in store</span>
    )
  return (
    <span className="sh-wl-price">
      {price.discountPercent > 0 ? (
        <>
          <b className="sh-store-sale">−{price.discountPercent}%</b>
          <s>{formatWas(price)}</s>
        </>
      ) : null}
      <strong>{formatPrice(price)}</strong>
      <span className="sh-wl-price__note">
        {price.discountPercent > 0 ? 'On sale on Steam' : 'On Steam'}
      </span>
    </span>
  )
}

function Row({
  entry,
  landscape,
  onRemove,
}: {
  entry: WishlistEntry
  landscape: boolean
  onRemove: () => void
}) {
  const art = landscape ? entry.headerUrl : entry.coverUrl
  return (
    <li className="sh-wl-row" aria-label={entry.title}>
      <span className="sh-wl-row__art" aria-hidden="true">
        {art ? (
          <CachedArtwork
            preview={art}
            alt=""
            className="sh-wl-row__image"
            fallback={<ArtFallback title={entry.title} />}
          />
        ) : (
          <ArtFallback title={entry.title} />
        )}
      </span>
      <span className="sh-wl-row__text">
        <span className="sh-wl-row__title">{entry.title}</span>
        <span className="sh-wl-row__sub">
          {entry.kind === 'wanted' ? 'Marked Wanted in your library' : 'Steam'}
        </span>
      </span>
      <PriceCell entry={entry} />
      <span className="sh-wl-row__actions">
        <Button variant="secondary" onClick={() => viewInStore(entry)}>
          View in store ↗
        </Button>
        <button
          type="button"
          className="sh-wl-link"
          aria-label={`Search Epic Games Store for ${entry.title}`}
          onClick={() => void storeIpc.open('epic', null, entry.title)}
        >
          Epic
        </button>
        <button
          type="button"
          className="sh-wl-link"
          aria-label={`Search GOG for ${entry.title}`}
          onClick={() => void storeIpc.open('gog', null, entry.title)}
        >
          GOG
        </button>
        <button
          type="button"
          className="sh-store-heart-btn sh-store-heart-btn--on"
          aria-label={`Remove ${entry.title} from wishlist`}
          onClick={onRemove}
        >
          <span aria-hidden="true">♥</span>
        </button>
      </span>
    </li>
  )
}

/** DISCOVER › Wishlist (OB3, AU7, ST11): games you want, with where to buy them and the price. */
export function WishlistPage() {
  const navigate = useNavigate()
  const client = useQueryClient()
  const aurora = useIsAurora()
  const studio = useIsStudio()
  const wishlist = useWishlist()
  const { remove } = useWishlistActions()
  const [sort, setSort] = useState<Sort>('recent')
  const seen = useMutation({
    mutationFn: storeIpc.noticeSeen,
    onSettled: () => client.invalidateQueries({ queryKey: ['store'] }),
  })
  const page = wishlist.data
  const entries = sorted(page?.entries ?? [], sort)
  const notice = page?.notice
  return (
    <section
      className="sh-store sh-wishlist"
      data-variant={aurora ? 'aurora' : studio ? 'studio' : 'obsidian'}
      aria-labelledby="wishlist-title"
    >
      <header className="sh-store__head">
        <h1 id="wishlist-title">Wishlist</h1>
        <span className="sh-store__count">
          {entries.length} {entries.length === 1 ? 'game' : 'games'}
        </span>
        {entries.length > 1 ? (
          <label className="sh-store__sort">
            Sort
            <select
              value={sort}
              onChange={(event) => setSort(event.target.value as Sort)}
            >
              {SORTS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </header>

      {notice ? (
        <div className="sh-alert sh-alert--info" role="status">
          <span>
            <b>Wanted is now part of your Wishlist.</b>{' '}
            {notice.movedToBacklog > 0
              ? `${notice.movedToBacklog} ${notice.movedToBacklog === 1 ? 'game' : 'games'} you already own moved to Backlog. `
              : ''}
            {notice.keptOnWishlist > 0
              ? `${notice.keptOnWishlist} you don’t own yet ${notice.keptOnWishlist === 1 ? 'is' : 'are'} listed here.`
              : ''}
          </span>
          <span className="sh-alert__actions">
            <Button variant="secondary" onClick={() => seen.mutate()}>
              Got it
            </Button>
          </span>
        </div>
      ) : null}
      {page?.offline ? (
        <div className="sh-alert sh-alert--warning" role="status">
          <span>
            <b>Prices can’t be updated right now.</b> Showing the last prices
            SHADOW HUB saw.
          </span>
        </div>
      ) : null}
      {wishlist.isError ? (
        <div className="sh-alert sh-alert--problem" role="alert">
          <span>
            <b>Your wishlist couldn’t be read.</b> It is still on this PC.
          </span>
          <span className="sh-alert__actions">
            <Button variant="secondary" onClick={() => void wishlist.refetch()}>
              Try again
            </Button>
          </span>
        </div>
      ) : null}

      {wishlist.isPending ? (
        <div className="sh-store__loading" role="status" aria-busy="true">
          Loading your wishlist…
        </div>
      ) : null}

      {page && entries.length === 0 ? (
        <div className="sh-store__empty-card">
          <p>
            <b>Your wishlist is empty.</b> Tap ♡ on a game in the Store to keep
            it here.
          </p>
          <Button
            onClick={() =>
              void navigate({
                to: '/discover/$page',
                params: { page: 'store' },
              })
            }
          >
            Open the Store
          </Button>
        </div>
      ) : null}

      {entries.length ? (
        <ul className="sh-wl-list" aria-label="Wishlist">
          {entries.map((entry) => (
            <Row
              key={entry.id}
              entry={entry}
              landscape={aurora}
              onRemove={() => remove.mutate(entry)}
            />
          ))}
        </ul>
      ) : null}
      <p className="sh-store__note">
        Buying always happens in the store. “View in store” opens the game’s
        official page (Epic and GOG open their own search); SHADOW HUB never
        sells or downloads games. Prices come from Steam when it shares them.
        When you install a wishlisted game it moves to your library and leaves
        this list.
      </p>
    </section>
  )
}
