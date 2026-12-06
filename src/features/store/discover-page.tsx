import { useParams } from '@tanstack/react-router'
import { StorePage } from './store-page'
import { WishlistPage } from './wishlist-page'

/** DISCOVER pages (D47, D48): Store, or Wishlist. */
export function DiscoverPage() {
  const { page } = useParams({ strict: false }) as { page?: string }
  return page === 'wishlist' ? <WishlistPage /> : <StorePage />
}
