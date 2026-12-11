import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { CachedArtwork } from '@/features/library/cached-artwork'
import type { LibraryItem } from '@/lib/ipc'
import type { TvLayout, TvTopBar } from '@/lib/couch-ipc'
import { useArt, useTvGames } from './tv-data'
import './tv-preview.css'

/** What the preview draws: a layout, with or without Spotlight's landscape focus, a theme and a top bar. */
export interface Previewed {
  layout: TvLayout
  landscape: boolean
  theme: string
  topBar: TvTopBar
}

/** The colours each theme draws Shadow Mode with (design 08); a custom theme uses Obsidian's. */
const THEMES: Record<string, { bg: string; accent: string; light?: boolean }> =
  {
    obsidian: { bg: '#07080a', accent: '#c6ff3d' },
    aurora: { bg: '#0f1630', accent: '#8b7cf6' },
    studio: { bg: '#f4f4f5', accent: '#2563eb', light: true },
    glass: { bg: '#1b2a3a', accent: '#ffffff' },
  }
const TABS = ['Home', 'Library', 'Store', 'Wishlist']

function Cover({
  game,
  width,
  height,
  ring,
  accent,
  bg,
}: {
  game: LibraryItem
  width: number
  height: number
  ring?: boolean
  accent: string
  bg: string
}) {
  const style: CSSProperties = {
    width,
    height,
    boxShadow: ring ? `0 0 0 4px ${bg}, 0 0 0 7px ${accent}` : undefined,
  }
  return (
    <span className="tv-pv__cover" style={style}>
      <CachedArtwork id={game.coverId} alt="" fallback={null} />
    </span>
  )
}

/** A landscape card: the game's background art, its title on it. */
function Wide({
  game,
  width,
  height,
  ring,
  accent,
  bg,
}: {
  game: LibraryItem
  width: number
  height: number
  ring?: boolean
  accent: string
  bg: string
}) {
  const hero = useArt(game.id, 'hero')
  return (
    <span
      className="tv-pv__cover"
      style={{
        width,
        height,
        boxShadow: ring ? `0 0 0 4px ${bg}, 0 0 0 7px ${accent}` : undefined,
      }}
    >
      <CachedArtwork id={hero ?? game.coverId} alt="" fallback={null} />
      <b className="tv-pv__ttl">{game.title}</b>
    </span>
  )
}

function Scene({
  games,
  previewed,
}: {
  games: LibraryItem[]
  previewed: Previewed
}) {
  const theme = THEMES[previewed.theme] ?? THEMES.obsidian!
  const { bg, accent, light } = theme
  const [first] = games
  const hero = useArt(first?.id, 'hero')
  const { layout, landscape, topBar } = previewed
  const fg = light ? '#111' : '#fff'
  const onAccent = light || previewed.theme === 'aurora' ? '#fff' : '#000'
  const wall = layout === 'wall'
  return (
    <div className="tv-pv__scene" style={{ background: bg, color: fg }}>
      {!wall && hero ? (
        <>
          <span className="tv-pv__art" style={{ opacity: light ? 0.25 : 0.9 }}>
            <CachedArtwork id={hero} alt="" fallback={null} />
          </span>
          <span
            className="tv-pv__fade"
            style={{
              background: `linear-gradient(90deg, ${bg} 10%, transparent 70%), linear-gradient(0deg, ${bg} 5%, transparent 55%)`,
            }}
          />
        </>
      ) : null}
      {topBar === 'icons' ? (
        <span className="tv-pv__dock">
          {TABS.concat(['Saves', 'Search']).map((tab, index) => (
            <i
              key={tab}
              style={index === 0 ? { background: '#fff' } : undefined}
            />
          ))}
        </span>
      ) : (
        <span className="tv-pv__tabs">
          {TABS.map((tab, index) => (
            <span
              key={tab}
              style={
                index === 0
                  ? { background: accent, color: onAccent }
                  : undefined
              }
            >
              {tab}
            </span>
          ))}
        </span>
      )}
      {wall ? (
        <div className="tv-pv__wall">
          {games.slice(0, 16).map((game, index) => (
            <Cover
              key={game.id}
              game={game}
              width={130}
              height={195}
              ring={index === 0}
              accent={accent}
              bg={bg}
            />
          ))}
        </div>
      ) : layout === 'rows' ? (
        ['CONTINUE PLAYING', 'RECENTLY ADDED'].map((label, row) => (
          <div key={label}>
            <b className="tv-pv__label" style={{ top: 130 + row * 280 }}>
              {label}
            </b>
            <div className="tv-pv__row" style={{ top: 160 + row * 280 }}>
              {games.slice(row * 4, row * 4 + 4).map((game, index) => (
                <Wide
                  key={game.id}
                  game={game}
                  width={300}
                  height={170}
                  ring={index === 0 && row === 0}
                  accent={accent}
                  bg={bg}
                />
              ))}
            </div>
          </div>
        ))
      ) : layout === 'inspector' ? (
        <>
          <div className="tv-pv__list">
            {games.slice(0, 8).map((game, index) => (
              <b key={game.id} style={{ opacity: index === 0 ? 1 : 0.55 }}>
                {game.title}
              </b>
            ))}
          </div>
        </>
      ) : (
        <>
          {first ? (
            <>
              <b
                className="tv-pv__title"
                style={{ top: layout === 'shelf' ? 330 : 150 }}
              >
                {first.title}
              </b>
              <span
                className="tv-pv__buttons"
                style={{ top: layout === 'shelf' ? 450 : 290 }}
              >
                <span style={{ background: accent, color: onAccent }}>
                  ▶ Play
                </span>
                <span>Details</span>
              </span>
            </>
          ) : null}
          <div
            className="tv-pv__row"
            style={{ top: layout === 'shelf' ? 90 : 440, left: 60 }}
          >
            {games
              .slice(0, 9)
              .map((game, index) =>
                index === 0 && landscape && layout === 'spotlight' ? (
                  <Wide
                    key={game.id}
                    game={game}
                    width={400}
                    height={225}
                    ring
                    accent={accent}
                    bg={bg}
                  />
                ) : (
                  <Cover
                    key={game.id}
                    game={game}
                    width={150}
                    height={225}
                    ring={index === 0}
                    accent={accent}
                    bg={bg}
                  />
                ),
              )}
          </div>
        </>
      )}
    </div>
  )
}

/**
 * A live mini Home with your own games, drawn as the chosen layout, theme and top bar would draw it (design 08). It is
 * drawn at 1280 x 720 and scaled to the frame it is in.
 */
export function TvPreview({
  previewed,
  className,
}: {
  previewed: Previewed
  className?: string
}) {
  const games = useTvGames('recent', 16)
  const all = useTvGames('all', 16)
  const items = games.data?.items.length
    ? games.data.items
    : (all.data?.items ?? [])
  const frame = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(0.4)
  useLayoutEffect(() => {
    const element = frame.current
    if (!element) return
    const fit = () => setScale(element.clientWidth / 1280)
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(fit)
    watch.observe(element)
    return () => watch.disconnect()
  }, [])
  return (
    <div
      ref={frame}
      className={className ? `tv-pv ${className}` : 'tv-pv'}
      role="img"
      aria-label="A preview of Home with your games"
    >
      <div className="tv-pv__fit" style={{ transform: `scale(${scale})` }}>
        <Scene games={items} previewed={previewed} />
      </div>
    </div>
  )
}
