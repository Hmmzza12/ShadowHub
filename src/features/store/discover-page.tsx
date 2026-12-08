import { useParams } from '@tanstack/react-router'
import { ProfilePage } from '@/features/profile/profile-page'
import { SmartCollections, WhatToPlay } from '@/features/preview/preview-pages'
import { StatsPage } from '@/features/stats/stats-page'
import { YearInReview } from '@/features/stats/year-in-review'
import { StorePage } from './store-page'
import { WishlistPage } from './wishlist-page'

/** DISCOVER pages (D47, D48, Part 5): Store, Wishlist, Stats, Year in review and the previews. */
export function DiscoverPage() {
  const { page } = useParams({ strict: false }) as { page?: string }
  switch (page) {
    case 'wishlist':
      return <WishlistPage />
    case 'stats':
      return <StatsPage />
    case 'year':
      return <YearInReview />
    case 'play':
      return <WhatToPlay />
    case 'smart':
      return <SmartCollections />
    case 'profile':
      return <ProfilePage />
    default:
      return <StorePage />
  }
}
