import { useEffect, useLayoutEffect, useRef } from 'react'
import { Link } from '@tanstack/react-router'
import { ActionKey } from '@/components/controller/action-key'
import { useActionKeys } from '@/components/controller/action-keys'
import { animateTo, motionAllowed } from '@/features/motion/motion'
import { playSound } from '@/features/sound/engine'
import { useDockShown } from './tv-dock-store'
import './tv-dock.css'

/** The icons, drawn on a 24 px grid (design 07). */
const ICONS: Record<string, string> = {
  Home: 'M3 11l9-7 9 7v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z',
  Library: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  Store: 'M5 8h14l-1 12H6zM9 8V6a3 3 0 016 0v2',
  Wishlist: 'M12 20s-7-4.4-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.6-7 10-7 10z',
  Collections: 'M4 7h16M4 12h16M4 17h16',
  Saves: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  Search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-3.5-3.5',
}

export interface DockTab {
  to: string
  label: string
}

/** How far an icon is from the middle of the row: the stagger runs outwards from the centre. */
const rank = (index: number, count: number) => Math.abs(index - (count - 1) / 2)

/**
 * Shadow Mode's top bar as a centred row of icons on a dark blurred strip (design 07), the label under the active
 * one and a white pill behind it. The pill slides to the tab you move to (a springy ease); the bar drops in with a
 * stagger from the centre when it shows and lifts out the same way when it folds away. With motion off it only fades.
 */
export function TvDock({
  tabs,
  current,
}: {
  tabs: readonly DockTab[]
  /** Index of the tab whose page is open, or -1 for none. */
  current: number
}) {
  const shown = useDockShown()
  const root = useRef<HTMLElement>(null)
  const pill = useRef<HTMLSpanElement>(null)
  const was = useRef({ shown: true, current })
  const parts = () => ({
    bar: root.current?.querySelector<HTMLElement>('.tv-dock__bar') ?? null,
    items: [
      ...(root.current?.querySelectorAll<HTMLElement>('.tv-dock__item') ?? []),
    ],
  })

  // The pill sits behind the active icon; it glides there when the tab changes.
  useLayoutEffect(() => {
    const element = pill.current
    const item = parts().items[current]
    if (!element || !item) return
    const x = item.offsetLeft
    if (was.current.current === current || !motionAllowed())
      element.style.transform = `translateX(${x}px)`
    else
      void animateTo(
        element,
        { translateX: x },
        { duration: 320, ease: 'outBack(1.3)' },
      )
    was.current.current = current
  }, [current])

  const { pad } = useActionKeys()

  // Showing and hiding (design 07's showDock and hideDock).
  useEffect(() => {
    if (was.current.shown === shown) return
    was.current.shown = shown
    const { bar, items } = parts()
    const element = pill.current
    if (!bar || !element) return
    const plain = !motionAllowed()
    root.current?.toggleAttribute('data-plain', plain)
    playSound(shown ? 'barShow' : 'barHide')
    if (shown) {
      void animateTo(
        bar,
        { opacity: 1, scaleX: 1 },
        { duration: 300, ease: 'outCubic' },
      )
      void animateTo(
        element,
        { opacity: 1, scale: 1 },
        { duration: 300, delay: 120, ease: 'outBack(1.6)' },
      )
      items.forEach(
        (item, index) =>
          void animateTo(
            item,
            { opacity: 1, translateY: 0 },
            {
              duration: 320,
              delay: plain ? 0 : rank(index, items.length) * 30,
              ease: 'outBack(1.4)',
            },
          ),
      )
    } else {
      items.forEach(
        (item, index) =>
          void animateTo(
            item,
            { opacity: 0, translateY: -26 },
            {
              duration: 240,
              delay: plain ? 0 : rank(index, items.length) * 25,
              ease: 'inCubic',
            },
          ),
      )
      void animateTo(
        element,
        { opacity: 0, scale: 0.6 },
        { duration: 220, ease: 'inCubic' },
      )
      void animateTo(
        bar,
        { opacity: 0, scaleX: 0.6 },
        { duration: 260, delay: 80, ease: 'inCubic' },
      )
    }
  }, [shown])

  return (
    <>
      <nav
        ref={root}
        className="tv-dock"
        aria-label="Shadow Mode"
        data-shown={shown}
      >
        <span className="tv-dock__bar" aria-hidden="true" />
        <span className="tv-dock__pill" ref={pill} aria-hidden="true" />
        {tabs.map((tab, index) => (
          <Link
            key={tab.to}
            to={tab.to}
            activeOptions={{ exact: true }}
            className="tv-dock__item"
            aria-label={tab.label}
            aria-current={index === current ? 'page' : undefined}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={ICONS[tab.label] ?? ICONS.Home} />
            </svg>
            <span className="tv-dock__label">{tab.label}</span>
          </Link>
        ))}
      </nav>
      <div className="tv-dock__peek" data-shown={!shown} aria-hidden="true">
        {pad ? (
          <>
            <ActionKey action="pageUp" /> <ActionKey action="pageDown" /> ·{' '}
          </>
        ) : null}
        ↑ Menu
      </div>
    </>
  )
}
