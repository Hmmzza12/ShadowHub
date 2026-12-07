import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'
import { toasts } from '@/features/feedback/toast-queue'

// jsdom has no layout/scrolling implementation; native/browser smoke tests cover rendering.
vi.stubGlobal('scrollTo', vi.fn())
Element.prototype.scrollIntoView = function () {}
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
})

// Long screen tests (TV collections, saves) can take over a second to settle when the whole
// suite runs in parallel; give findBy / waitFor 3 s instead of 1 s.
configure({ asyncUtilTimeout: 3000 })

// Windows' "reduce motion" is on in tests: the motion moments (D54) then apply their final state
// at once, as they do for a person who asked for less motion, so screens never wait on a fade.
// Tests of the motion guard itself set their own conditions.
beforeEach(() => {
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
  toasts.resume()
  for (let shown = toasts.getSnapshot(); shown.length > 0;) {
    for (const toast of shown) toasts.dismiss(toast.id)
    shown = toasts.getSnapshot()
  }
})
