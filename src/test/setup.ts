import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'
import { toasts } from '@/features/feedback/toast-queue'
import { setMotionConditions } from '@/features/motion/motion'
import { rememberStartup } from '@/features/motion/startup-store'
import { introGate } from '@/features/launch/launch-store'
import { tvModal } from '@/features/tv/tv-modal-store'

// D70: in the app, Reduce motion is Off by default (every animation plays). The tests keep the harness they
// always had, so that screens never wait on a fade: "Follow Windows" with Windows' animations off (see the
// matchMedia stub below). The real default is checked on its own, with `vi.importActual`.
vi.mock('@/lib/ui-ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ui-ipc')>()
  return {
    ...actual,
    defaultUiPreferences: {
      ...actual.defaultUiPreferences,
      motionIgnoreSystem: false,
    },
  }
})

// jsdom has no layout/scrolling implementation; native/browser smoke tests cover rendering.
vi.stubGlobal('scrollTo', vi.fn())
Element.prototype.scrollIntoView = function () {}
// jsdom has no canvas: a canvas has no drawing context here, quietly (covers read their colour from one).
HTMLCanvasElement.prototype.getContext = (() => null) as never
// jsdom does not implement the native dialog top layer/focus trap; browser smoke covers it.
HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}
HTMLDialogElement.prototype.show = function () {
  this.open = true
}
HTMLDialogElement.prototype.close = function () {
  this.open = false
}

// Build-time flag from vite.config.ts; tests run like a release build (no design preview).
Object.assign(globalThis, {
  __DESIGN_PREVIEW__: false,
  __BETA__: false,
  __TEST_SERVICE__: true,
  __CLOUD_ENDPOINT__: 'https://cloud.example',
})

// Long screen tests (TV collections, saves) can take over a second to settle when the whole
// suite runs in parallel; give findBy / waitFor 3 s instead of 1 s.
configure({ asyncUtilTimeout: 3000 })

// Windows' "reduce motion" is on in tests: the motion moments (D54) then apply their final state
// at once, as they do for a person who asked for less motion, so screens never wait on a fade.
// Tests of the motion guard itself set their own conditions.
beforeEach(() => {
  // The first-launch intro does not own the screen in the tests (it has its own).
  introGate.set('none')
  setMotionConditions({ ignoreSystem: false })
  // No start-up logo over the screens under test (it has its own tests).
  rememberStartup({
    on: false,
    performance: false,
    reduceMotion: false,
    ignoreSystem: false,
  })
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)',
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
})

// The toast queue is one object for the whole file. A toast one test raised ("Game added") lives
// five seconds, so without this it showed up in whichever test ran next and made `findByText`
// find two. Each test starts with nothing showing and nothing waiting.
afterEach(() => {
  cleanup()
  // A question a test left open (a Shadow Mode modal) never reaches the next test.
  tvModal.closeAll()
  toasts.resume()
  for (let shown = toasts.getSnapshot(); shown.length > 0;) {
    for (const toast of shown) toasts.dismiss(toast.id)
    shown = toasts.getSnapshot()
  }
})
