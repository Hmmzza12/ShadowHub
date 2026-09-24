import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, vi } from 'vitest'

// jsdom has no layout/scrolling implementation; native/browser smoke tests cover rendering.
vi.stubGlobal('scrollTo', vi.fn())

afterEach(cleanup)
