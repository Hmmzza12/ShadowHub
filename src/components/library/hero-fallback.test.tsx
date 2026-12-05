import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { HeroFallback } from './game-art'

describe('HeroFallback (D55)', () => {
  it('sets the game name on a tinted panel and stays out of the accessibility tree', () => {
    const { container } = render(<HeroFallback title="Ashen Gate" />)
    const panel = container.querySelector('.sh-hero-fallback')!
    expect(panel).toHaveAttribute('aria-hidden', 'true')
    expect(panel).toHaveTextContent('Ashen Gate')
  })
})
