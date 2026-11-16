import { useParams } from '@tanstack/react-router'
import { LaterUpdate } from '@/features/settings/settings-controls'

const PAGES: Record<string, { title: string; text: string }> = {
  store: {
    title: 'Store',
    text: 'Search any game on any store, see if you own it, and open its official store page. Nothing is bought or downloaded here.',
  },
  wishlist: {
    title: 'Wishlist',
    text: 'Games you want, with where to buy them and the price when the store shares it. Local and free.',
  },
}

/** DISCOVER › Store and Wishlist (D47, D51): placeholders until Step 5C E builds them. */
export function DiscoverLater() {
  const { page } = useParams({ strict: false }) as { page?: string }
  const entry = PAGES[page ?? ''] ?? PAGES.store!
  return (
    <section className="sh-later-page" aria-labelledby="later-title">
      <h1 id="later-title" className="sh-later-page__title">
        {entry.title}
      </h1>
      <p className="sh-later-page__text">{entry.text}</p>
      <LaterUpdate />
    </section>
  )
}
