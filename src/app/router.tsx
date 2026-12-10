import type { QueryClient } from '@tanstack/react-query'
import {
  createHashHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Navigate,
  type RouterHistory,
} from '@tanstack/react-router'
import { Shell } from './shell'
import { NotFound } from './not-found'
import { DetailsPage, type DetailsTab } from '@/features/details/details-page'
import { SettingsPage } from '@/features/settings/settings-page'
import { ModeRoot } from '@/features/couch/mode-root'
import { TvLayout } from '@/features/tv/tv-layout'
import { TvHome } from '@/features/tv/tv-home'
import { TvLibrary } from '@/features/tv/tv-library'
import { TvDetails, type TvTab } from '@/features/tv/tv-details'
import { TvCollections } from '@/features/tv/tv-collections'
import { TvProfile } from '@/features/tv/tv-profile'
import { TvSaves } from '@/features/tv/tv-saves'
import { TvSearch } from '@/features/tv/tv-search'
import { TvSettings } from '@/features/tv/tv-settings'
import { CouchGameRedirect } from '@/features/tv/couch-redirect'
import { DiscoverPage } from '@/features/store/discover-page'
import { TvStore, TvWishlist } from '@/features/tv/tv-store'
import {
  WelcomePage,
  type WelcomeStep,
} from '@/features/onboarding/welcome-page'

export interface LibrarySearch {
  filter?: string
  q?: string
}

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: ModeRoot,
  notFoundComponent: NotFound,
})
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: () => <Navigate to="/library" replace />,
})
const libraryRoute = createRoute({
  getParentRoute: () => desktopRoute,
  path: '/library',
  // ?filter=favorites | installed | wanted | collection:<id> | source:<id> …, ?q=search text
  validateSearch: (search: Record<string, unknown>): LibrarySearch => ({
    filter: typeof search.filter === 'string' ? search.filter : undefined,
    q: typeof search.q === 'string' ? search.q : undefined,
  }),
  // D94: the desktop shell draws the library itself (it stays mounted under a game's page).
  component: () => null,
})
const gameRoute = createRoute({
  getParentRoute: () => desktopRoute,
  path: '/game/$gameId',
  // ?tab=achievements | saves | news (Overview when absent)
  validateSearch: (search: Record<string, unknown>): { tab?: DetailsTab } => ({
    tab:
      search.tab === 'achievements' ||
      search.tab === 'saves' ||
      search.tab === 'news'
        ? search.tab
        : undefined,
  }),
  component: DetailsPage,
})
const settingsRoute = createRoute({
  getParentRoute: () => desktopRoute,
  path: '/settings',
  // ?page=appearance | library | games | controllers | sound | saves | cloud | plans | account …
  validateSearch: (
    search: Record<string, unknown>,
  ): { page?: string; game?: string } => ({
    page: typeof search.page === 'string' ? search.page : undefined,
    // Saves & backups › one game's save history.
    game: typeof search.game === 'string' ? search.game : undefined,
  }),
  component: SettingsPage,
})
// Dev and test builds only (VITE_DESIGN_PREVIEW=1); release builds drop the preview code.
const designPreviewRoute = createRoute({
  getParentRoute: () => desktopRoute,
  path: '/dev/feedback',
  component: __DESIGN_PREVIEW__
    ? lazyRouteComponent(
        () => import('@/features/dev/feedback-preview'),
        'FeedbackPreview',
      )
    : NotFound,
})
const desktopRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'desktop',
  component: Shell,
})
// DISCOVER › Store and Wishlist (D47, D48, D51).
const discoverRoute = createRoute({
  getParentRoute: () => desktopRoute,
  path: '/discover/$page',
  component: DiscoverPage,
})
// The welcome (onboarding, 5.9): shown on a new PC until finished or skipped.
const STEPS: WelcomeStep[] = ['welcome', 'find', 'scan', 'yours', 'ready']
const welcomeRoute = createRoute({
  getParentRoute: () => desktopRoute,
  path: '/welcome',
  validateSearch: (
    search: Record<string, unknown>,
  ): { step?: WelcomeStep } => ({
    step: STEPS.includes(search.step as WelcomeStep)
      ? (search.step as WelcomeStep)
      : undefined,
  }),
  component: WelcomePage,
})
// TV mode (5.6). Couch mode's old addresses redirect here.
const tvRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/tv',
  component: TvLayout,
})
const tvHome = createRoute({
  getParentRoute: () => tvRoute,
  path: '/',
  component: TvHome,
})
const tvLibrary = createRoute({
  getParentRoute: () => tvRoute,
  path: '/library',
  component: TvLibrary,
})
const tvGame = createRoute({
  getParentRoute: () => tvRoute,
  path: '/game/$gameId',
  validateSearch: (search: Record<string, unknown>): { tab?: TvTab } => ({
    tab:
      search.tab === 'achievements' ||
      search.tab === 'saves' ||
      search.tab === 'news'
        ? search.tab
        : undefined,
  }),
  component: TvDetails,
})
const tvCollections = createRoute({
  getParentRoute: () => tvRoute,
  path: '/collections',
  validateSearch: (search: Record<string, unknown>): { open?: string } => ({
    open: typeof search.open === 'string' ? search.open : undefined,
  }),
  component: TvCollections,
})
const tvStore = createRoute({
  getParentRoute: () => tvRoute,
  path: '/store',
  component: TvStore,
})
const tvWishlist = createRoute({
  getParentRoute: () => tvRoute,
  path: '/wishlist',
  component: TvWishlist,
})
const tvSaves = createRoute({
  getParentRoute: () => tvRoute,
  path: '/saves',
  component: TvSaves,
})
const tvSearch = createRoute({
  getParentRoute: () => tvRoute,
  path: '/search',
  component: TvSearch,
})
const tvSettings = createRoute({
  getParentRoute: () => tvRoute,
  path: '/settings',
  component: TvSettings,
})
const tvProfile = createRoute({
  getParentRoute: () => tvRoute,
  path: '/profile',
  component: TvProfile,
})
const couchRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: '/couch',
  component: () => <Navigate to="/tv" replace />,
})
const couchGameRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: '/couch/game/$gameId',
  component: CouchGameRedirect,
})
const couchSettingsRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: '/couch/settings',
  component: () => <Navigate to="/tv/settings" replace />,
})
const routeTree = rootRoute.addChildren([
  indexRoute,
  desktopRoute.addChildren([
    libraryRoute,
    gameRoute,
    settingsRoute,
    designPreviewRoute,
    welcomeRoute,
    discoverRoute,
  ]),
  tvRoute.addChildren([
    tvHome,
    tvLibrary,
    tvGame,
    tvStore,
    tvWishlist,
    tvCollections,
    tvSaves,
    tvSearch,
    tvSettings,
    tvProfile,
  ]),
  couchRedirect,
  couchGameRedirect,
  couchSettingsRedirect,
])

export function createAppRouter(
  queryClient: QueryClient,
  history?: RouterHistory,
) {
  return createRouter({
    routeTree,
    history: history ?? createHashHistory(),
    context: { queryClient },
  })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>
  }
}
