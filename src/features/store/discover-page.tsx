import { Navigate, useParams } from '@tanstack/react-router'
import { ProfilePage } from '@/features/profile/profile-page'
import { StatsPage } from '@/features/stats/stats-page'
import { YearInReview } from '@/features/stats/year-in-review'
import { StorePage } from './store-page'
import { WishlistPage } from './wishlist-page'

/** DISCOVER pages (D47, D48, Part 5): Store, Wishlist, Stats, Year in review and the profile. */
export function DiscoverPage() {
  const { page } = useParams({ strict: false }) as { page?: string }
  switch (page) {
    case 'wishlist':
      return <WishlistPage />
    case 'stats':
      return <StatsPage />
    case 'year':
      return <YearInReview />
    // The sample pages show invented games: an old link or a typed address goes to the library.
    case 'play':
    case 'smart':
      return <Navigate to="/library" replace />
    case 'profile':
      return <ProfilePage />
    default:
      return <StorePage />
  }
}
