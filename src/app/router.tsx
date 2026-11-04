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
import { LibraryPage } from '@/features/library/library-page'
import { SettingsPage } from '@/features/settings/settings-page'
import { ModeRoot } from '@/features/couch/mode-root'
import { CouchLayout } from '@/features/couch/couch-layout'
import { CouchLibrary } from '@/features/couch/couch-library'
import { CouchDetails } from '@/features/couch/couch-details'
import { CouchSettingsPage } from '@/features/couch/couch-settings'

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
  component: LibraryPage,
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
  desktopRoute.addChildren([libraryRoute, settingsRoute, designPreviewRoute]),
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
