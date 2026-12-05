import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach, vi } from 'vitest'

// jsdom has no layout/scrolling implementation; native/browser smoke tests cover rendering.
vi.stubGlobal('scrollTo', vi.fn())
Element.prototype.scrollIntoView = function () {}
// jsdom does not implement the native dialog top layer/focus trap; browser smoke covers it.
HTMLDialogElement.prototype.showModal = function () {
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

afterEach(cleanup)
