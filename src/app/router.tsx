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
import { LibraryRoute } from '@/features/library/library-route'
import { DetailsPage, type DetailsTab } from '@/features/details/details-page'
import { SettingsPage } from '@/features/settings/settings-page'
import { ModeRoot } from '@/features/couch/mode-root'
import { CouchLayout } from '@/features/couch/couch-layout'
import { CouchLibrary } from '@/features/couch/couch-library'
import { CouchDetails } from '@/features/couch/couch-details'
import { CouchSettingsPage } from '@/features/couch/couch-settings'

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
  component: LibraryRoute,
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
const couchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/couch',
  component: CouchLayout,
})
const couchLibrary = createRoute({
  getParentRoute: () => couchRoute,
  path: '/',
  component: CouchLibrary,
})
const couchGame = createRoute({
  getParentRoute: () => couchRoute,
  path: '/game/$gameId',
  component: CouchDetails,
})
const couchSettings = createRoute({
  getParentRoute: () => couchRoute,
  path: '/settings',
  component: CouchSettingsPage,
})
const routeTree = rootRoute.addChildren([
  indexRoute,
  desktopRoute.addChildren([
    libraryRoute,
    gameRoute,
    settingsRoute,
    designPreviewRoute,
  ]),
  couchRoute.addChildren([couchLibrary, couchGame, couchSettings]),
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
