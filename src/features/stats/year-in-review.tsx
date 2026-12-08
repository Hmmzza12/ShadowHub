import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import { useProfile } from '@/features/profile/use-profile'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { useStats } from './stats-data'
import { drawCard, makeCards, type Card } from './year-cards'
import './stats.css'

function CardFace({ card }: { card: Card }) {
  return (
    <div className="sh-yir__card" aria-live="polite">
      <p className="sh-yir__eyebrow">{card.eyebrow}</p>
      <h2 className="sh-yir__title">{card.title}</h2>
      {card.big ? <p className="sh-yir__big">{card.big}</p> : null}
      {card.lines.map((line) => (
        <p key={line} className="sh-yir__line">
          {line}
        </p>
      ))}
      {card.covers?.length ? (
        <div className="sh-yir__covers" aria-hidden="true">
          {card.covers.map((id) => (
            <CachedArtwork
              key={id}
              id={id}
              alt=""
              className="sh-yir__cover"
              fallback={null}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** DISCOVER › Year in review (C3): six cards made on this PC; save or copy as an image. */
export function YearInReview() {
  const navigate = useNavigate()
  const [year] = useState<number | null>(null)
  const stats = useStats('year', year)
  const name = useProfile().data?.name
  const cards = useMemo(
    () => (stats.data ? makeCards(stats.data) : []),
    [stats.data],
  )
  const [index, setIndex] = useState(0)
  const [status, setStatus] = useState<string | null>(null)
  const card = cards[Math.min(index, cards.length - 1)]
  const next = () =>
    setIndex((current) => Math.min(cards.length - 1, current + 1))
  const previous = () => setIndex((current) => Math.max(0, current - 1))
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight') next()
      if (event.key === 'ArrowLeft') previous()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const close = () =>
    void navigate({ to: '/discover/$page', params: { page: 'stats' } })

  const save = async () => {
    if (!card) return
    const blob = await drawCard(card)
    if (!blob) return setStatus('The image could not be made.')
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = `shadow-hub-${stats.data?.year}-${card.id}.png`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000)
    setStatus('Saved. It is yours to share; nothing was posted.')
  }
  const copy = async () => {
    if (!card) return
    try {
      const blob = await drawCard(card)
      if (!blob) throw new Error('no image')
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': blob }),
      ])
      setStatus('Copied. Paste it where you like; nothing was posted.')
    } catch {
      setStatus('This window can’t copy images. Use Save as image instead.')
    }
  }
  const empty = stats.data && cards.length === 0
  return (
    <section className="sh-yir" aria-labelledby="yir-title">
      <div className="sh-yir__stage">
        {card ? (
          <button
            type="button"
            className="sh-yir__stagebtn"
            aria-label="Next card"
            onClick={next}
          >
            <CardFace card={card} />
            <span className="sh-yir__progress" aria-hidden="true">
              {cards.map((entry, position) => (
                <i key={entry.id} data-done={position <= index || undefined} />
              ))}
            </span>
          </button>
        ) : null}
        {stats.isPending ? <p role="status">Making your year…</p> : null}
        {empty ? (
          <p className="sh-statp__empty">
            No play recorded this year yet. Play a game and come back.
          </p>
        ) : null}
        {stats.isError ? (
          <p role="alert">Your year couldn’t be read. Nothing was changed.</p>
        ) : null}
      </div>
      <aside className="sh-yir__side">
        <h1 id="yir-title">Year in review</h1>
        {name ? <p className="sh-yir__who">{name}’s year in games.</p> : null}
        <p>Six short cards. Click or press → for the next one.</p>
        <Button onClick={() => void save()} disabled={!card}>
          Save as image
        </Button>
        <Button
          variant="secondary"
          onClick={() => void copy()}
          disabled={!card}
        >
          Copy image
        </Button>
        <Button variant="secondary" onClick={close}>
          Close
        </Button>
        <p className="sh-yir__fine">
          Made on this PC. Sharing is up to you; nothing is posted for you.
        </p>
        {status ? (
          <p className="sh-yir__fine" role="status">
            {status}
          </p>
        ) : null}
      </aside>
    </section>
  )
}
