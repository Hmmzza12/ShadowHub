import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import { useProfile } from '@/features/profile/use-profile'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { motionAllowed } from '@/features/motion/motion'
import { countUp, swipeStory } from '@/features/motion/pack-1'
import { confetti } from '@/features/motion/pack-3'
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

/** The whole number a big line starts with: "1,234 h" is 1,234, "3.4 h" counts the 3 and keeps ".4 h". */
function leadingNumber(text: string) {
  const grouped = /^\d[\d.,'’\s]*(?=\D|$)/.exec(text)?.[0].trim() ?? ''
  const value = Number(grouped.replace(/\D/g, ''))
  if (grouped && value.toLocaleString() === grouped)
    return {
      value,
      write: (shown: number) => shown.toLocaleString(),
      rest: text.slice(grouped.length),
    }
  const whole = /^\d+/.exec(text)?.[0]
  return whole
    ? {
        value: Number(whole),
        write: String,
        rest: text.slice(whole.length),
      }
    : null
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
  // D66 (11): the old card swipes away turning a little, the next swipes in, the big number counts up.
  const stage = useRef<HTMLButtonElement>(null)
  const leaving = useRef<{ node: HTMLElement; direction: 1 | -1 } | null>(null)
  const go = (step: 1 | -1) => {
    const face = stage.current?.querySelector<HTMLElement>('.sh-yir__card')
    const target = Math.min(cards.length - 1, Math.max(0, index + step))
    if (face && target !== index)
      leaving.current = {
        node: face.cloneNode(true) as HTMLElement,
        direction: step,
      }
    setIndex(target)
  }
  const next = () => go(1)
  const previous = () => go(-1)
  // D66 (29): one burst of confetti on the last card, in the theme's colours, once per open.
  const burst = useRef(false)
  useEffect(() => {
    if (burst.current || cards.length === 0 || index < cards.length - 1) return
    const face = stage.current?.querySelector<HTMLElement>('.sh-yir__card')
    if (!face) return
    burst.current = true
    const box = face.getBoundingClientRect()
    const styles = getComputedStyle(document.documentElement)
    const colours = [
      '--sh-accent',
      '--sh-saves',
      '--sh-warning',
      '--sh-foreground',
      '--sh-problems',
    ]
      .map((name) => styles.getPropertyValue(name).trim())
      .filter(Boolean)
    if (colours.length === 0) return
    void confetti(
      { x: box.left + box.width / 2, y: box.top + box.height * 0.45 },
      colours,
    )
  }, [index, cards.length])
  useLayoutEffect(() => {
    const swipe = leaving.current
    leaving.current = null
    const face = stage.current?.querySelector<HTMLElement>('.sh-yir__card')
    if (!swipe || !face || !stage.current || !motionAllowed()) return
    const ghost = swipe.node
    ghost.setAttribute('aria-hidden', 'true')
    ghost.style.cssText = 'position:absolute;inset:0;pointer-events:none'
    face.parentElement?.appendChild(ghost)
    swipeStory(ghost, face, swipe.direction)
    window.setTimeout(() => ghost.remove(), 500)
  }, [index])
  // The first card counts up too. A game's title is never counted, even "7 Days to Die".
  const shownId = card?.id
  const full = card?.big ?? ''
  useLayoutEffect(() => {
    const face = stage.current?.querySelector<HTMLElement>('.sh-yir__card')
    const text = face?.querySelector('.sh-yir__big')?.firstChild
    if (!face || !text) return
    text.nodeValue = full
    const number = shownId === 'top' ? null : leadingNumber(full)
    if (!number || !motionAllowed()) return
    // The next card reuses this text, so a count still going must stop when the card changes.
    let current = true
    const finish = () => {
      current = false
      face.removeAttribute('aria-busy')
    }
    // Read aloud once, when the count is over.
    face.setAttribute('aria-busy', 'true')
    void countUp(
      number.value,
      (shown) => {
        if (current) text.nodeValue = `${number.write(shown)}${number.rest}`
      },
      { delay: 120 },
    ).finally(() => {
      if (current) text.nodeValue = full
      finish()
    })
    return finish
  }, [shownId, full])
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
            ref={stage}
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
