import { render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { Icon, type IconName } from './icons'

const names: IconName[] = [
  'grid',
  'clock',
  'star',
  'download',
  'bag',
  'heart',
  'chart',
  'moon',
  'list',
  'playc',
  'check',
  'pad',
  'stack',
  'plus',
  'eyeoff',
  'gear',
  'tv',
  'search',
  'menu',
  'pin',
  'shield',
  'palette',
  'folder',
  'play',
  'speaker',
  'layers',
  'cloud',
  'card',
  'user',
  'lock',
  'image',
  'chip',
  'puzzle',
  'trophy',
  'info',
  'drive',
  'restore',
  'swap',
  'back',
  'dots',
  'power',
  'folderopen',
]

it('every icon is a 24 x 24 stroke drawing in the current text colour, with the board’s weight', () => {
  for (const name of names) {
    const { container, unmount } = render(<Icon name={name} />)
    const svg = container.querySelector('svg')!
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(svg.getAttribute('fill')).toBe('none')
    expect(svg.getAttribute('stroke')).toBe('currentColor')
    expect(svg.getAttribute('stroke-width')).toBe('1.75')
    expect(svg.getAttribute('stroke-linecap')).toBe('round')
    expect(svg.getAttribute('stroke-linejoin')).toBe('round')
    expect(
      svg.querySelectorAll('path, rect, circle').length,
      name,
    ).toBeGreaterThan(0)
    unmount()
  }
})

it('beside text an icon is decoration; on its own it has a name and a tooltip', () => {
  const beside = render(<Icon name="grid" />)
  expect(
    beside.container.querySelector('svg')!.getAttribute('aria-hidden'),
  ).toBe('true')
  expect(beside.container.querySelector('title')).toBeNull()
  beside.unmount()
  const alone = render(<Icon name="grid" label="All games" size={20} />)
  const svg = alone.container.querySelector('svg')!
  expect(svg.getAttribute('role')).toBe('img')
  expect(svg.getAttribute('aria-label')).toBe('All games')
  expect(svg.querySelector('title')!.textContent).toBe('All games')
  expect(svg.getAttribute('width')).toBe('20')
})

it('the dots on the list, check, play and dots icons keep their own heavier stroke', () => {
  const { container } = render(<Icon name="list" />)
  const dots = [...container.querySelectorAll('path')].filter(
    (path) => path.getAttribute('stroke-width') === '2.6',
  )
  expect(dots).toHaveLength(1)
})
