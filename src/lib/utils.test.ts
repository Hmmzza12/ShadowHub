import { expect, it } from 'vitest'
import { cn } from './utils'

it('combines conditional classes and resolves Tailwind conflicts', () => {
  expect(cn('px-2', false, { 'font-semibold': true }, 'px-4')).toBe(
    'font-semibold px-4',
  )
})
