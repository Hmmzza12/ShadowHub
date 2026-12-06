import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { metadataIpc } from '@/lib/metadata-ipc'
import { ArtFallback, GameArt } from './game-art'

afterEach(() => vi.restoreAllMocks())

function show(node: React.ReactNode) {
  vi.spyOn(metadataIpc, 'image').mockRejectedValue('no picture in this test')
  return render(
    <QueryClientProvider client={new QueryClient()}>
      {node}
    </QueryClientProvider>,
  )
}

describe('a game with no cover (B4)', () => {
  it('builds one from its background, with the title over a scrim when there is no logo', () => {
    const { container } = show(
      <ArtFallback title="Ashen Gate" heroId="hero-1" />,
    )
    expect(container.querySelector('.sh-art-bgcover')).not.toBeNull()
    expect(container.querySelector('.sh-art-bgcover__scrim')).not.toBeNull()
    expect(
      container.querySelector('.sh-art-bgcover__title b'),
    ).toHaveTextContent('Ashen Gate')
    expect(container.querySelector('.sh-art-fallback')).toBeNull()
  })

  it('puts the logo in the title place when the game has one', () => {
    const { container } = show(
      <ArtFallback title="Ashen Gate" heroId="hero-1" logoId="logo-1" />,
    )
    expect(container.querySelector('.sh-art-bgcover__logo')).not.toBeNull()
    expect(container.querySelector('.sh-art-fallback')).toBeNull()
  })

  it('is only the lettered tile when the game has no art at all', () => {
    const { container } = show(<ArtFallback title="Ashen Gate" />)
    expect(container.querySelector('.sh-art-fallback')).not.toBeNull()
    expect(container.querySelector('.sh-art-bgcover')).toBeNull()
  })

  it('GameArt passes the background down when there is no cover, and not when there is one', () => {
    const none = show(<GameArt title="A" heroId="hero-1" />)
    expect(none.container.querySelector('.sh-art-bgcover')).not.toBeNull()
    none.unmount()
    // With a cover the cover is asked for; the background-built one only shows as the fallback.
    const metadata = vi.spyOn(metadataIpc, 'image').mockRejectedValue('x')
    render(
      <QueryClientProvider client={new QueryClient()}>
        <GameArt title="B" coverId="cover-1" heroId="hero-1" />
      </QueryClientProvider>,
    )
    expect(metadata).toHaveBeenCalledWith('cover-1')
  })
})
