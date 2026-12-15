import { useEffect, useRef, useState } from 'react'
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { Btn, Field } from '@/features/details/properties-kit'
import { CachedArtwork } from '@/features/library/cached-artwork'
import {
  artPickerIpc,
  SGDB_DIMENSIONS,
  SGDB_STYLES,
  sgdbError,
  type PickerKind,
  type SgdbFilters,
  type SgdbGame,
  type SgdbImage,
} from '@/lib/art-picker-ipc'
import type { LibraryItem } from '@/lib/ipc'

const RATIOS: Record<PickerKind, string> = {
  cover: '2 / 3',
  wide: '92 / 43',
  hero: '96 / 31',
  logo: '16 / 9',
  icon: '1 / 1',
  square: '1 / 1',
}

const STYLE_NAMES: Record<string, string> = {
  alternate: 'Alternate',
  blurred: 'Blurred',
  white_logo: 'White logo',
  material: 'Material',
  no_logo: 'No logo',
  official: 'Official',
  white: 'White',
  black: 'Black',
  custom: 'Custom',
}

/**
 * The artwork picker's SteamGridDB tab (Round 3C): only with the person's own key. The game is found by its
 * Steam app first, else by name with a chooser; filters (static or animated, style, size, sort), cards with
 * score, HD, artist and Animated badges, and more pages as the grid scrolls. Without a key, a short card that
 * opens SteamGridDB's API page and saves a pasted key.
 */
export function SgdbPanel({
  game,
  kind,
  tv,
  chosen,
  filtersOpen,
  onChoose,
  onNeedsDesktop,
}: {
  game: LibraryItem
  kind: PickerKind
  tv: boolean
  chosen: number | null
  /** Shadow Mode shows the filters when Y is pressed; the desktop always. */
  filtersOpen: boolean
  onChoose: (image: SgdbImage) => void
  onNeedsDesktop: () => void
}) {
  const client = useQueryClient()
  const start = useQuery({
    queryKey: ['sgdb', 'start', game.id],
    queryFn: () => artPickerIpc.sgdbStart(game.id),
    retry: false,
  })
  const [picked, setPicked] = useState<SgdbGame | null>(null)
  // "Key saved" after a save (and whether SteamGridDB could check it); the key form while changing it.
  const [saved, setSaved] = useState<{ checked: boolean } | null>(null)
  const [changing, setChanging] = useState(false)
  const remove = useMutation({
    mutationFn: artPickerIpc.sgdbRemoveKey,
    onSuccess: () => {
      setSaved(null)
      setChanging(false)
      void client.invalidateQueries({ queryKey: ['sgdb'] })
    },
  })
  const keySaved = (checked: boolean) => {
    setSaved({ checked })
    setChanging(false)
    // The status is asked again at once, so the results load right away.
    void client.invalidateQueries({ queryKey: ['sgdb'] })
  }
  const [choosing, setChoosing] = useState(false)
  const [filters, setFilters] = useState<Omit<SgdbFilters, 'page'>>({
    animation: 'all',
    style: null,
    dimension: null,
    sort: 'liked',
  })
  // A new kind has its own styles and sizes.
  const [lastKind, setLastKind] = useState(kind)
  if (lastKind !== kind) {
    setLastKind(kind)
    setFilters((now) => ({ ...now, style: null, dimension: null }))
  }
  const target = picked ?? start.data?.game ?? null
  const credits = useQuery({
    queryKey: ['artwork', 'credits', game.id],
    queryFn: () => artPickerIpc.credits(game.id),
    retry: false,
  })
  const current = credits.data?.find((credit) => credit.kind === kind)?.imageId
  const images = useInfiniteQuery({
    queryKey: ['sgdb', 'images', target?.id, kind, filters],
    queryFn: ({ pageParam }) =>
      artPickerIpc.sgdbImages(target!.id, kind, {
        ...filters,
        page: pageParam,
      }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      last.length >= 24 ? pages.length : undefined,
    enabled: !!target && !!start.data?.hasKey,
    retry: false,
  })
  const all = images.data?.pages.flat() ?? []

  // More pages as the end of the grid comes into view.
  const sentinel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = sentinel.current
    if (!element || !images.hasNextPage) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting))
        void images.fetchNextPage()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [images, images.hasNextPage])

  if (start.isPending)
    return (
      <p role="status" className="sh-ap__note">
        Looking on SteamGridDB…
      </p>
    )
  if (start.isError)
    return (
      <p role="alert" className="sh-ap__note">
        {sgdbError(start.error)}
      </p>
    )
  if (!start.data.hasKey || changing)
    return (
      <NoKey
        tv={tv}
        changing={changing}
        onNeedsDesktop={onNeedsDesktop}
        onSaved={keySaved}
        onCancel={changing ? () => setChanging(false) : undefined}
      />
    )

  const styles = SGDB_STYLES[kind]
  const sizes = SGDB_DIMENSIONS[kind]
  return (
    <div className="sh-sgdb">
      {saved ? (
        <p role="status" className="sh-ap__note sh-sgdb__saved">
          Key saved.
          {saved.checked
            ? ''
            : ' SteamGridDB could not be reached to check it; results load when it answers.'}
        </p>
      ) : null}
      <div className="sh-sgdb__keylinks">
        <button
          type="button"
          className="sh-sgdb__link"
          onClick={() => (tv ? onNeedsDesktop() : setChanging(true))}
        >
          Change key
        </button>
        <button
          type="button"
          className="sh-sgdb__link"
          disabled={remove.isPending}
          onClick={() => remove.mutate()}
        >
          Remove key
        </button>
        {remove.isError ? (
          <span role="alert">{sgdbError(remove.error)}</span>
        ) : null}
      </div>
      <div className="sh-sgdb__game">
        <span>
          {target ? (
            <>
              <b>{target.name}</b>
              {target.year ? ` (${target.year})` : ''}
              <small>
                {picked
                  ? ' · chosen by you'
                  : start.data.steamAppId
                    ? ' · matched by its Steam app'
                    : ''}
              </small>
            </>
          ) : (
            'Which game is this on SteamGridDB?'
          )}
        </span>
        <Btn onClick={() => setChoosing((open) => !open)}>
          {target ? 'Not this game?' : 'Find the game'}
        </Btn>
      </div>
      {choosing || !target ? (
        <GameChooser
          initial={game.title}
          tv={tv}
          onNeedsDesktop={onNeedsDesktop}
          onPick={(found) => {
            setPicked(found)
            setChoosing(false)
          }}
        />
      ) : null}
      {target && (filtersOpen || !tv) ? (
        <div className="sh-sgdb__filters" role="group" aria-label="Filters">
          <div className="sh-sgdb__seg" role="radiogroup" aria-label="Motion">
            {(['all', 'static', 'animated'] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={filters.animation === value}
                onClick={() => setFilters({ ...filters, animation: value })}
              >
                {value === 'all'
                  ? 'All'
                  : value === 'static'
                    ? 'Static'
                    : 'Animated'}
              </button>
            ))}
          </div>
          <label className="sh-sgdb__select">
            Style
            <select
              value={filters.style ?? ''}
              onChange={(event) =>
                setFilters({ ...filters, style: event.target.value || null })
              }
            >
              <option value="">Any</option>
              {styles.map((style) => (
                <option key={style} value={style}>
                  {STYLE_NAMES[style] ?? style}
                </option>
              ))}
            </select>
          </label>
          {sizes.length ? (
            <label className="sh-sgdb__select">
              Size
              <select
                value={filters.dimension ?? ''}
                onChange={(event) =>
                  setFilters({
                    ...filters,
                    dimension: event.target.value || null,
                  })
                }
              >
                <option value="">Any</option>
                {sizes.map((size) => (
                  <option key={size} value={size}>
                    {size.replace('x', ' × ')}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="sh-sgdb__select">
            Sort
            <select
              value={filters.sort}
              onChange={(event) =>
                setFilters({
                  ...filters,
                  sort: event.target.value as SgdbFilters['sort'],
                })
              }
            >
              <option value="liked">Most liked</option>
              <option value="newest">Newest</option>
            </select>
          </label>
        </div>
      ) : null}
      {images.isError ? (
        <p role="alert" className="sh-ap__note">
          {sgdbError(images.error)}
        </p>
      ) : null}
      {images.isSuccess && all.length === 0 ? (
        <p className="sh-ap__note">
          No {kindWord(kind)} on SteamGridDB for this game with these filters.
        </p>
      ) : null}
      {target ? (
        <div
          className="sh-ap__grid sh-sgdb__grid"
          data-kind={kind}
          role="group"
          aria-label="SteamGridDB pictures"
          aria-busy={images.isFetching || undefined}
        >
          {all.map((image) => (
            <SgdbCard
              key={image.id}
              image={image}
              ratio={RATIOS[kind]}
              chosen={chosen === image.id}
              current={current === image.id}
              onChoose={() => onChoose(image)}
            />
          ))}
          {images.isPending || images.isFetchingNextPage
            ? Array.from({ length: 6 }, (_, index) => (
                <span
                  key={`skeleton-${index}`}
                  className="sh-sgdb__skeleton sh-skeleton__art"
                  style={{ aspectRatio: RATIOS[kind] }}
                  aria-hidden="true"
                />
              ))
            : null}
        </div>
      ) : null}
      {images.hasNextPage ? (
        <div ref={sentinel} className="sh-sgdb__more">
          <Btn
            disabled={images.isFetchingNextPage}
            onClick={() => void images.fetchNextPage()}
          >
            {images.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Btn>
        </div>
      ) : null}
    </div>
  )
}

function kindWord(kind: PickerKind) {
  return kind === 'hero'
    ? 'backgrounds'
    : kind === 'cover'
      ? 'covers'
      : `${kind} pictures`
}

function SgdbCard({
  image,
  ratio,
  chosen,
  current,
  onChoose,
}: {
  image: SgdbImage
  ratio: string
  chosen: boolean
  current: boolean
  onChoose: () => void
}) {
  return (
    <button
      type="button"
      className="sh-ap__opt sh-sgdb__card"
      style={{ aspectRatio: ratio }}
      aria-pressed={chosen}
      aria-label={[
        image.artist ? `By ${image.artist}` : 'SteamGridDB picture',
        `${image.upvotes} likes`,
        image.hd ? 'HD' : null,
        image.animated ? 'animated' : null,
        current ? 'current' : null,
      ]
        .filter(Boolean)
        .join(', ')}
      onClick={onChoose}
    >
      <CachedArtwork
        preview={image.thumb}
        alt=""
        className="sh-ap__image"
        skeleton
        fallback={
          <span className="sh-ap__none">
            {image.animated ? 'Animated' : 'No preview'}
          </span>
        }
      />
      <span className="sh-sgdb__badges" aria-hidden="true">
        <span className="sh-sgdb__badge">▲ {image.upvotes}</span>
        {image.hd ? <span className="sh-sgdb__badge">HD</span> : null}
        {image.animated ? (
          <span className="sh-sgdb__badge sh-sgdb__badge--anim">Animated</span>
        ) : null}
      </span>
      {current ? <span className="sh-ap__cur">CURRENT</span> : null}
      {image.artist ? (
        <span className="sh-sgdb__artist" aria-hidden="true">
          {image.avatar ? (
            <CachedArtwork
              preview={image.avatar}
              alt=""
              className="sh-sgdb__avatar"
              fallback={null}
            />
          ) : null}
          {image.artist}
        </span>
      ) : null}
    </button>
  )
}

function GameChooser({
  initial,
  tv,
  onPick,
  onNeedsDesktop,
}: {
  initial: string
  tv: boolean
  onPick: (game: SgdbGame) => void
  onNeedsDesktop: () => void
}) {
  const [term, setTerm] = useState(initial)
  const found = useQuery({
    queryKey: ['sgdb', 'search', term],
    queryFn: () => artPickerIpc.sgdbSearch(term),
    enabled: term.trim().length > 0,
    retry: false,
  })
  return (
    <div className="sh-sgdb__chooser">
      {tv ? (
        <Btn onClick={onNeedsDesktop}>Search by another name…</Btn>
      ) : (
        <Field
          label="Search SteamGridDB by name"
          value={term}
          maxLength={200}
          onCommit={(text) => setTerm(text || initial)}
        />
      )}
      {found.isError ? (
        <p role="alert" className="sh-ap__note">
          {sgdbError(found.error)}
        </p>
      ) : null}
      {found.isSuccess && found.data.length === 0 ? (
        <p className="sh-ap__note">No game by that name on SteamGridDB.</p>
      ) : null}
      <ul className="sh-sgdb__games" aria-label="Games on SteamGridDB">
        {(found.data ?? []).map((game) => (
          <li key={game.id}>
            <button type="button" onClick={() => onPick(game)}>
              {game.name}
              {game.year ? <small> {game.year}</small> : null}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** No key yet (or a new one): where to get one, and a field to paste it (the desktop only). */
function NoKey({
  tv,
  changing,
  onSaved,
  onCancel,
  onNeedsDesktop,
}: {
  tv: boolean
  changing: boolean
  onSaved: (checked: boolean) => void
  onCancel?: () => void
  onNeedsDesktop: () => void
}) {
  const [key, setKey] = useState('')
  const save = useMutation({
    mutationFn: () => artPickerIpc.sgdbSaveKey(key),
    onSuccess: (result) => {
      setKey('')
      onSaved(result.checked)
    },
  })
  return (
    <div className="sh-sgdb__nokey" role="group" aria-label="SteamGridDB key">
      <b>
        {changing
          ? 'Change your SteamGridDB API key'
          : 'Add your free SteamGridDB API key to browse community artwork'}
      </b>
      <p>
        SteamGridDB is a community site of game artwork. Your key stays in
        Windows Credential Manager on this PC.
      </p>
      <div className="sh-ap__r">
        <Btn onClick={() => void artPickerIpc.sgdbOpenApiPage()}>
          Get a free key ↗
        </Btn>
        {tv ? (
          <Btn tone="primary" onClick={onNeedsDesktop}>
            Paste a key…
          </Btn>
        ) : null}
        {onCancel ? <Btn onClick={onCancel}>Cancel</Btn> : null}
      </div>
      {tv ? null : (
        <form
          className="sh-sgdb__keyform"
          onSubmit={(event) => {
            event.preventDefault()
            save.mutate()
          }}
        >
          <label>
            API key
            <input
              className="sh-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={key}
              maxLength={600}
              onChange={(event) => {
                setKey(event.target.value)
                if (save.isError) save.reset()
              }}
            />
          </label>
          <Btn
            tone="primary"
            type="submit"
            disabled={!key.trim() || save.isPending}
          >
            {save.isPending ? 'Checking…' : 'Save key'}
          </Btn>
        </form>
      )}
      {save.isError ? (
        <p role="alert" className="sh-ap__note sh-sgdb__error">
          {sgdbError(save.error)}
        </p>
      ) : null}
    </div>
  )
}
