import { fireEvent, render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { TvPan } from './tv-pan'

it('says when it is scrolled, so the hero keeps the name clear of the top bar', () => {
  const { container } = render(<TvPan>rows</TvPan>)
  const pan = container.querySelector('.tv-pan')!
  expect(pan).not.toHaveAttribute('data-scrolled')
  pan.scrollTop = 118
  fireEvent.scroll(pan)
  expect(pan).toHaveAttribute('data-scrolled')
  pan.scrollTop = 0
  fireEvent.scroll(pan)
  expect(pan).not.toHaveAttribute('data-scrolled')
})
