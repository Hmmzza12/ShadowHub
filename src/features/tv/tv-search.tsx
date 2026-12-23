import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { playSound } from '@/features/sound/engine'
import { shakeIcon } from '@/features/motion/pack-3'
import { staggerResults } from '@/features/motion/pack-2'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { notReadyWords, storeLabel } from '@/components/library/game-text'
import { useAppearance } from '@/features/appearance/appearance-context'
import { useCollections } from '@/features/shell/shell-data'
import { libraryIpc } from '@/lib/ipc'
import { FAVORITE_HINT, useFocusWithin } from './tv-data'
import { TvHints } from './tv-hints'
import { keptList } from './tv-return'
import { TvKeyboard } from './tv-keyboard'
import { TvCover } from './tv-tiles'
import './tv.css'

/** D3 search: keyboard and live results; with nothing found the keyboard stays open (D7). */
export function TvSearch() {
  const navigate = useNavigate()
  const { appearance } = useAppearance()
  const [query, setQuery] = useState(() => keptList() ?? '')
  const [term, setTerm] = useState(() => keptList() ?? '')
  useEffect(() => {
    const timer = setTimeout(() => setTerm(query.trim()), 150)
    return () => clearTimeout(timer)
  }, [query])
  const games = useQuery({
    queryKey: ['library', 'tv-search', term],
    queryFn: () => libraryIpc.page(0, 8, 'all', term.toLowerCase()),
    enabled: term.length > 0,
    retry: false,
  })
  const collections = useCollections()
  const matching = term
    ? (collections.data ?? []).filter((collection) =>
        collection.name.toLowerCase().includes(term.toLowerCase()),
      )
    : []
  const onKeyboard = useFocusWithin('.tv-kb')
  const items = games.data?.items ?? []
  const total = games.data?.total ?? 0
  const nothing =
    term.length > 0 && games.isSuccess && total === 0 && matching.length === 0

  // D66 (17, 28): the results slide in one after another; "Nothing matches" shakes its icon once.
  const results = useRef<HTMLDivElement>(null)
  const icon = useRef<HTMLSpanElement>(null)
  const ids = items.map((game) => game.id).join('|')
  useLayoutEffect(() => {
    if (term && results.current)
      staggerResults(
        results.current.querySelectorAll<HTMLElement>('.tv-search__game'),
      )
  }, [term, ids])
  useEffect(() => {
    if (nothing && icon.current) {
      void shakeIcon(icon.current)
      playSound('error')
    }
  }, [nothing, term])

  // RB jumps from the keyboard to the results.
  useEffect(() => {
    const onTab = (event: Event) => {
      event.preventDefault()
      const step = (event as CustomEvent<1 | -1>).detail
      const target =
        step === 1
          ? document.querySelector<HTMLElement>(
              '.tv-search__results [data-game-id], .tv-search__results button',
            )
          : document.querySelector<HTMLElement>('.tv-kb [data-focus-default]')
      target?.focus()
    }
    window.addEventListener('tv-tab', onTab)
    return () => window.removeEventListener('tv-tab', onTab)
  }, [])

  return (
    <section
      className={
        appearance.resolvedThemeId === 'aurora'
          ? 'tv-screen tv-search tv-search--card'
          : 'tv-screen tv-search'
      }
      data-tv-view={query}
      aria-label="Search"
    >
      <div className="tv-search__keyboard">
        <TvKeyboard
          value={query}
          onChange={setQuery}
          onDone={() =>
            document
              .querySelector<HTMLElement>('.tv-search__results button')
              ?.focus()
          }
        />
      </div>
      <div className="tv-search__results" aria-live="polite" ref={results}>
        {term ? (
          <div className="tv-search__summary">
            {total.toLocaleString()} {total === 1 ? 'game' : 'games'} ·{' '}
            {matching.length}{' '}
            {matching.length === 1 ? 'collection' : 'collections'}
          </div>
        ) : null}
        {nothing ? (
          <div className="tv-empty tv-empty--inline">
            <span className="tv-empty__icon" aria-hidden="true" ref={icon}>
              ⌕
            </span>
            <h1>Nothing matches “{term}”</h1>
            <p>
              Check the spelling, or try part of the name. The keyboard stays
              open.
            </p>
          </div>
        ) : null}
        {items.length ? (
          <>
            <div className="tv-menu-group__label">GAMES</div>
            <div className="tv-search__games">
              {items.map((game) => (
                <div key={game.id} className="tv-search__game">
                  <TvCover
                    game={game}
                    caption={false}
                    onOpen={() =>
                      void navigate({
                        to: '/tv/game/$gameId',
                        params: { gameId: game.id },
                      })
                    }
                  />
                  <div className="tv-search__name">{game.title}</div>
                  <div className="tv-search__meta">
                    {storeLabel(game) ?? 'Personal'}
                    {notReadyWords(game) ? ` · ${notReadyWords(game)}` : ''}
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : null}
        {matching.length ? (
          <>
            <div className="tv-menu-group__label">COLLECTIONS</div>
            {matching.slice(0, 4).map((collection) => (
              <button
                key={collection.id}
                type="button"
                className="tv-menu-item"
                onClick={() =>
                  void navigate({
                    to: '/tv/collections',
                    search: { open: collection.id },
                  })
                }
              >
                <span className="tv-menu-item__icon" aria-hidden="true">
                  ▤
                </span>
                <span className="tv-menu-item__label">{collection.name}</span>
                <span className="tv-menu-item__detail">
                  {collection.gameCount}{' '}
                  {collection.gameCount === 1 ? 'game' : 'games'}
                </span>
              </button>
            ))}
          </>
        ) : null}
      </div>
      <TvHints
        hints={
          onKeyboard
            ? [
                { action: 'confirm', label: 'Type' },
                { action: 'options', label: 'Delete' },
                { action: 'favorite', label: 'Space' },
                { action: 'next', label: 'Results', buttons: ['rightBumper'] },
                { action: 'back', label: 'Close keyboard' },
              ]
            : [
                { action: 'confirm', label: 'Open' },
                FAVORITE_HINT,
                {
                  action: 'previous',
                  label: 'Keyboard',
                  buttons: ['leftBumper'],
                },
                { action: 'back', label: 'Close' },
              ]
        }
      />
    </section>
  )
}
