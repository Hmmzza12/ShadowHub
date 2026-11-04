import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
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
Object.assign(globalThis, { __DESIGN_PREVIEW__: false })

afterEach(cleanup)
