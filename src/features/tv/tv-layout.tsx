import './tv-studio.css'
import { playSound } from '@/features/sound/engine'
import './tv-studio-pages.css'
import { focusRelease, focusSpring } from '@/features/motion/moments'
import { HoldRing, type HoldRingState } from './tv-hold-ring'
import { PadGoneCard } from './tv-pad-gone'
import { TvModalHost } from './tv-modal'
import { useTvModalOpen } from './tv-modal-store'
import { onTvGameGone, removeFromLibraryTv, useLeaveTvGame } from './tv-remove'
import { useNoTipsOrContextMenu } from './tv-quiet'
import { HintSlotContext } from './tv-hint-slot'
import { keepFocusClear } from './tv-clearance'
import { ActionKey } from '@/components/controller/action-key'
import { keptGameGone, restoreTvView } from './tv-return'
import { gamePlace, tileFor, type GamePlace } from './tv-next'
import { TvToasts } from './tv-toasts'
import { openShadowMode } from '@/features/motion/pack-3'
import {
  cancelGlideRing,
  glidePill,
  glideRing,
  leavePage,
  rectOfElement,
  slideTab,
} from '@/features/motion/pack-1'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { unlinked } from '@/components/library/game-text'
import { warmCovers } from '@/features/library/cover-cache'
import { coversAhead } from './tv-warm'
import { filterChip } from './tv-chips'
import {
  Link,
  Outlet,
  useNavigate,
  useRouter,
  useRouterState,
} from '@tanstack/react-router'
import { PadKey } from '@/components/controller/pad-key'
import { useController } from '@/features/controller/controller-context'
import { hintGlyphs, useHintStyle } from '@/features/controller/hint-style'
import {
  ACTION_EVENT,
  buttonActions,
  emitAction,
  isDirection,
  type Action,
} from '@/features/controller/input'
import {
  focusables,
  focusScope,
  moveFocus,
  nearestTo,
  type Rect,
} from '@/features/controller/spatial'
import { useBanner } from '@/features/feedback/banners'
import { useUiPreferencesQuery } from '@/features/settings/ui-preferences'
import { defaultUiPreferences } from '@/lib/ui-ipc'
import { GlassBackdrop } from '@/features/appearance/glass/glass-backdrop'
import { PlusBadge } from '@/components/shell/plus-badge'
import { useSavesBadge } from '@/features/saves/saves-overview'
import { ProfileAvatar } from '@/features/profile/profile-avatar'
import { useProfile } from '@/features/profile/use-profile'
import { useProfileState, useRunningGame } from '@/features/shell/shell-data'
import { PropertiesDialog } from '@/features/details/properties-dialog'
import { TvCanvas } from './tv-canvas'
import { useClock, useToggleFavorite, useTvSettings } from './tv-data'
import { tvFocus } from './tv-focus'
import { closeGame, openLocked } from './tv-open'
import { ArtworkHost } from '@/features/artwork/artwork-host'
import {
  artworkPicker,
  useArtworkAsked,
} from '@/features/artwork/artwork-store'
import { RateHost } from '@/features/rating/rate-host'
import { rateSheet, useRateGame } from '@/features/rating/rate-store'
import { TvDock } from './tv-dock'
import { tvDock } from './tv-dock-store'
import { PowerMenu } from './tv-menus'
import { tvProperties, useTvProperties } from './tv-properties'
import { QuickMenu } from './tv-quick-menu'
import { configureRumble, pulse } from './rumble'
import './tv.css'
import './tv-orbit.css'

const TABS = [
  ['/tv', 'Home'],
  ['/tv/library', 'Library'],
  ['/tv/store', 'Store'],
  ['/tv/wishlist', 'Wishlist'],
  ['/tv/collections', 'Collections'],
  ['/tv/saves', 'Saves'],
] as const

/** Holding ≡ this long opens the power menu instead of the quick menu (D2). */
const HOLD_MS = 650

/** A short pulse on the item a screen change has just given focus to, so it is clear where you are. */
function highlight(element: HTMLElement) {
  element.setAttribute('data-pulse', '')
  element.addEventListener(
    'animationend',
    () => element.removeAttribute('data-pulse'),
    { once: true },
  )
  // With motion off there is no animation to end.
  window.setTimeout(() => element.removeAttribute('data-pulse'), 900)
}

function tabOf(path: string) {
  const index = TABS.findIndex(([to]) => to !== '/tv' && path.startsWith(to))
  return index < 0 ? 0 : index
}

/** The big pages in the order of the top bar, for the side a new one comes in from; -1 for a game's page. */
const PAGES = [
  ...TABS.map(([to]) => to),
  '/tv/search',
  '/tv/profile',
  '/tv/settings',
]
function pageOf(path: string) {
  if (path === '/tv' || path === '/tv/') return 0
  return PAGES.findIndex((to) => to !== '/tv' && path.startsWith(to))
}

/**
 * TV mode's shell (NMain, Batch D): nav tabs, clock, saves badge and banner on a 1280 × 720 canvas
 * scaled to the screen (D32). The pad and the keyboard drive one focus; B goes back one step and
 * never leaves TV mode; ≡ opens the quick menu, holding it the power menu.
 */
export function TvLayout() {
  const path = useRouterState({ select: (s) => s.location.pathname })
  const navigate = useNavigate()
  const router = useRouter()
  const queryClient = useQueryClient()
  const { pads, active, settings } = useController()
  const toggleFavorite = useToggleFavorite()
  const hintStyle = useHintStyle()
  const { topBar } = useTvSettings()
  const detected = pads.find((candidate) => candidate.index === active)
  const glyphs = hintGlyphs(detected, hintStyle)
  const pad = glyphs.showPad ? detected : undefined
  const clock = useClock()
  const badge = useSavesBadge()
  const banner = useBanner()
  const profile = useProfileState()
  const mine = useProfile().data
  const running = useRunningGame()
  useEffect(() => {
    configureRumble({ enabled: settings.rumble && !running, padIndex: active })
  }, [active, running, settings.rumble])
  // The quick menu acts on the game the TV focus is on. Each screen sets it again as its games take
  // focus, so after a move to another screen none is meant until one does (Settings has none).
  useLayoutEffect(() => {
    tvFocus.set(null)
  }, [path])
  const [menu, setMenu] = useState<null | 'quick' | 'power'>(null)
  // Game properties, full screen over the screen (opened from the quick menu or a game's page).
  const properties = useTvProperties()
  const rating = useRateGame()
  const picking = useArtworkAsked()
  const asking = useTvModalOpen()
  // B from a game's page: the screen it was opened from comes back with its lists where they were, and the game's tile
  // takes focus again.
  const cameFrom = useRef(path)
  useEffect(() => {
    const before = cameFrom.current
    cameFrom.current = path
    if (before.startsWith('/tv/game/') && !path.startsWith('/tv/game/'))
      restoreTvView()
  }, [path])
  // The one hint bar of the shell: every screen's hints are drawn in it.
  const [hintBar, setHintBar] = useState<HTMLElement | null>(null)
  useNoTipsOrContextMenu()
  useEffect(() => {
    tvProperties.close()
    rateSheet.close()
    artworkPicker.close()
  }, [path])
  const [holdRing, setHoldRing] = useState<HoldRingState>('idle')
  const holdSound = useRef(0)
  // D67: the quick menu's sheet slides in and out with a sound of its own.
  const wasMenu = useRef(menu)
  useEffect(() => {
    if (menu === 'quick' && wasMenu.current !== 'quick') playSound('quickOpen')
    else if (menu === null && wasMenu.current === 'quick')
      playSound('quickClose')
    wasMenu.current = menu
  }, [menu])
  const hold = useRef<{ timer: number; frame: number } | null>(null)
  const lastFocus = useRef<HTMLElement | null>(null)
  // Settings (5.7): A on a game opens details or plays; holding ≡ opens the power menu or not.
  const ui = useUiPreferencesQuery().data ?? defaultUiPreferences
  const preferences = useRef(ui)
  useEffect(() => {
    preferences.current = ui
  }, [ui])

  // D54: the focused tile's art springs to 1.09 and settles at 1.06 (260 ms); it goes back when
  // focus leaves. Instant (steady 1.06 only) with reduced motion, performance mode or a game.
  useEffect(() => {
    const art = (target: EventTarget | null) =>
      (target as HTMLElement | null)
        ?.closest?.('.tv-cover, .tv-landscape')
        ?.querySelector<HTMLElement>('.tv-cover__art, .tv-landscape__art') ??
      null
    // D66 (2): a copy of the ring slides from the tile that had focus to the one that has it now.
    let previous: HTMLElement | null = null
    let before: HTMLElement | null = null
    const tile = (target: EventTarget | null) =>
      (target as HTMLElement | null)?.closest?.<HTMLElement>(
        '.tv-cover, .tv-landscape',
      ) ?? null
    const enter = (event: FocusEvent) => {
      const element = art(event.target)
      const next = tile(event.target)
      if (previous && next && previous !== next) void glideRing(previous, next)
      // D103: the icon bar folds away while focus moves between games, and shows when focus goes up to it.
      if (previous && next && previous !== next) tvDock.hide()
      if ((event.target as HTMLElement).closest?.('.tv-dock')) tvDock.show()
      // D75: the covers 1–2 rows ahead are asked for and decoded now, so they are there when the grid scrolls.
      if (next) warmCovers(queryClient, coversAhead(next))
      // D67: along a row the tock's pitch follows the game; to another row it is lower and rounder;
      // anywhere else focus gives the tiniest tick. The first focus of a screen is silent.
      const target = event.target as HTMLElement
      if (before && before !== target) {
        if (next && previous && previous !== next) {
          const along =
            Math.abs(
              previous.getBoundingClientRect().top -
                next.getBoundingClientRect().top,
            ) <
            next.getBoundingClientRect().height / 2
          if (along)
            playSound('move', {
              position: next.parentElement
                ? [...next.parentElement.children].indexOf(next)
                : 0,
            })
          else playSound('row')
        } else if (
          !next &&
          (!target.closest('dialog') || before.closest('dialog'))
        )
          playSound('focus')
      }
      before = target
      previous = next
      if (element) void focusSpring(element)
    }
    const leave = (event: FocusEvent) => {
      const element = art(event.target)
      if (element) void focusRelease(element)
      // Focus went somewhere that is not a tile (a tab, a button, a menu): the ring has nowhere to slide to,
      // and the next tile to take focus is not "the one the ring was on": without this, coming back from
      // Play to a tile slid a ring in from the tile that had focus long before, which looked like two
      // tiles selected (D92).
      if (!tile(event.relatedTarget)) {
        cancelGlideRing()
        previous = null
      }
    }
    document.addEventListener('focusin', enter)
    document.addEventListener('focusout', leave)
    return () => {
      document.removeEventListener('focusin', enter)
      document.removeEventListener('focusout', leave)
    }
  }, [queryClient])

  // D93: Shadow Mode is never see-through (tv.css paints the page's own colour under everything).
  useEffect(() => {
    const root = document.documentElement
    root.dataset.shadow = 'on'
    return () => {
      delete root.dataset.shadow
    }
  }, [])

  // D66 (33): Shadow Mode opens with a cascade: the art fades up, the tabs drop in, the title rises
  // and the first row of games comes in from the left. Once, when the mode opens.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const main = document.querySelector('.tv-main')
      openShadowMode({
        art: main?.querySelector<HTMLElement>('.tv-backdrop') ?? null,
        tabs: document.querySelector<HTMLElement>('.tv-tabs'),
        title: main?.querySelector<HTMLElement>('.tv-hero-title') ?? null,
        tiles:
          main?.querySelectorAll<HTMLElement>(
            '.tv-row .tv-cover, .tv-row .tv-landscape',
          ) ?? [],
      })
    }, 200)
    return () => window.clearTimeout(timer)
  }, [])

  // D98: what each screen had focused last (a game's tile), so coming back to it lands where you were.
  const remembered = useRef(new Map<string, string>())
  useEffect(() => {
    const note = (event: FocusEvent) => {
      const id = (event.target as HTMLElement | null)?.closest?.<HTMLElement>(
        '[data-game-id]',
      )?.dataset.gameId
      if (id) remembered.current.set(path, id)
    }
    document.addEventListener('focusin', note)
    return () => document.removeEventListener('focusin', note)
  }, [path])

  // First focus (D44: the same in both themes) lands once the screen's content has loaded: on the game the screen
  // had focused last, else on its first item; a screen that marks none gets its first item after a moment, so
  // focus is never nowhere. A short pulse tells the person where it is.
  useEffect(() => {
    let frame = 0
    const started = performance.now()
    const settle = () => {
      const scope = document.querySelector('[data-tv-scope]')
      const active = document.activeElement
      if (
        scope?.contains(active) &&
        active !== scope &&
        active !== document.body
      )
        return
      const id = remembered.current.get(path)
      const target =
        (id
          ? scope?.querySelector<HTMLElement>(
              `[data-game-id="${CSS.escape(id)}"]`,
            )
          : null) ?? scope?.querySelector<HTMLElement>('[data-focus-default]')
      const waited = performance.now() - started
      const first =
        waited > 1500
          ? (focusables(
              document.querySelector('.tv-main') ?? document.body,
            )[0] ??
            scope?.querySelector<HTMLElement>(
              'nav[aria-label="Shadow Mode"] a',
            ))
          : null
      const landing = target ?? first
      if (landing) {
        landing.focus()
        highlight(landing)
      } else if (waited < 3000) frame = requestAnimationFrame(settle)
    }
    frame = requestAnimationFrame(settle)
    return () => cancelAnimationFrame(frame)
  }, [path])

  // D98: focus is never lost. If the item that had it goes away (a list that reloads, a row that is removed), it
  // moves to the item nearest the place it was. A screen change is the screen's own first focus, above.
  // A game that leaves its list gives focus to the next one, also when a menu over the screen was what took it away.
  const lastPlace = useRef<{ element: HTMLElement; rect: Rect } | null>(null)
  const lastGame = useRef<GamePlace | null>(null)
  useLayoutEffect(() => {
    lastPlace.current = null
    lastGame.current = null
  }, [path])
  useEffect(() => {
    let frame = 0
    const remember = (event: FocusEvent) => {
      const element = event.target
      if (element instanceof HTMLElement && element !== document.body)
        lastPlace.current = { element, rect: element.getBoundingClientRect() }
      // The menus are not in the page: the game they are about stays the one to come back to.
      if (element instanceof HTMLElement && element.closest('.tv-main'))
        lastGame.current = gamePlace(element)
    }
    const recover = () => {
      const place = lastPlace.current
      const scope = focusScope()
      const active = document.activeElement
      if (!place || !scope || !document.hasFocus()) return
      if (active && active !== document.body && scope.contains(active)) return
      if (
        place.element.isConnected &&
        scope.contains(place.element) &&
        !place.element.closest('[inert]')
      ) {
        place.element.focus()
        return
      }
      const next =
        (scope.tagName !== 'DIALOG' && lastGame.current
          ? tileFor(lastGame.current, scope.querySelector('.tv-main'))
          : null) ?? nearestTo(scope, place.rect, place.element)
      if (next) {
        next.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        next.focus({ preventScroll: true })
      }
    }
    const watch = new MutationObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(recover)
    })
    const shell = document.querySelector('[data-tv-scope]')
    if (shell)
      watch.observe(shell, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['inert', 'hidden', 'disabled'],
      })
    document.addEventListener('focusin', remember)
    // Whatever takes focus stays fully visible between the top bar and the hint bar, never under either.
    const clear = (event: Event) => {
      if (event.target instanceof HTMLElement) keepFocusClear(event.target)
    }
    document.addEventListener('focusin', clear)
    return () => {
      cancelAnimationFrame(frame)
      watch.disconnect()
      document.removeEventListener('focusin', remember)
      document.removeEventListener('focusin', clear)
    }
  }, [])

  useEffect(() => {
    const bindings = JSON.parse(settings.bindingsJson) as number[]
    const menuIndex = bindings[buttonActions.indexOf('menu')]!
    const pad = () =>
      active === null ? null : (navigator.getGamepads?.()[active] ?? null)

    const endHold = (open: 'quick' | 'power') => {
      if (!hold.current) return
      window.clearTimeout(hold.current.timer)
      cancelAnimationFrame(hold.current.frame)
      hold.current = null
      window.clearTimeout(holdSound.current)
      setHoldRing(open === 'power' ? 'done' : 'cancel')
      if (open === 'power') pulse('tick')
      setMenu(open)
    }
    const startHold = (keyboard: boolean) => {
      if (hold.current) return
      if (document.querySelector('dialog[open].tv-sheet')) {
        setMenu(null)
        return
      }
      const timer = preferences.current.holdPowerMenu
        ? window.setTimeout(() => endHold('power'), HOLD_MS)
        : 0
      const watch = () => {
        if (!hold.current) return
        const pressed = pad()?.buttons[menuIndex]?.pressed ?? false
        if (!pressed) endHold('quick')
        else hold.current.frame = requestAnimationFrame(watch)
      }
      hold.current = { timer, frame: 0 }
      if (preferences.current.holdPowerMenu) {
        setHoldRing('fill')
        // D67: the rising sound starts only if the hold lasts (a tap for the quick menu stays quiet).
        holdSound.current = window.setTimeout(() => playSound('hold'), 180)
      }
      if (!keyboard) hold.current.frame = requestAnimationFrame(watch)
    }

    const send = (name: string, detail: unknown) => {
      const event = new CustomEvent(name, {
        detail,
        bubbles: true,
        cancelable: true,
      })
      const target = document.activeElement ?? document.body
      target.dispatchEvent(event)
      return event.defaultPrevented
    }

    const act = (pressed: Action) => {
      const scope = focusScope()
      if (!scope) return
      // D57: while a game opens, nothing is pressed: Play is always one more deliberate press.
      if (openLocked()) return
      // "Open details first" off: on a game, A plays and X opens its details.
      const onGame =
        scope.tagName !== 'DIALOG' &&
        !!(document.activeElement as HTMLElement | null)?.closest(
          '[data-game-id]',
        )
      const swap = onGame && !preferences.current.openDetailsFirst
      const action: Action =
        swap && pressed === 'confirm'
          ? 'options'
          : swap && pressed === 'options'
            ? 'confirm'
            : pressed
      if (action === 'menu') return startHold(false)
      if (isDirection(action)) {
        const from = document.activeElement
        // D82: Down from the top tabs goes to the filter chips (the selected one), not past them to a game; where
        // there are none (Home), to the screen's first item (its Play button), not to whatever lies below the
        // tab.
        if (
          action === 'down' &&
          from instanceof HTMLElement &&
          from.closest('nav[aria-label="Shadow Mode"]')
        ) {
          const entry =
            filterChip(scope) ??
            focusables(scope.querySelector('.tv-main') ?? scope)[0]
          if (entry) {
            entry.focus({ preventScroll: true })
            entry.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            return
          }
        }
        if (!send('tv-direction', action)) {
          moveFocus(action)
          // D67: a game with nowhere further to go in that direction gives a soft thud.
          if (
            document.activeElement === from &&
            from instanceof HTMLElement &&
            from.closest('.tv-cover, .tv-landscape')
          )
            playSound('edge')
        }
        return
      }
      if (action === 'confirm') {
        playSound('select')
        const focused = document.activeElement
        if (focused instanceof HTMLElement && scope.contains(focused))
          focused.click()
        else focusables(scope)[0]?.focus()
        return
      }
      if (action === 'back') {
        playSound('back')
        // Back goes back one step; on the TV home it does nothing. Leaving TV mode is the power
        // menu's "Exit TV mode", the quick menu's "Back to desktop mode", or F11.
        if (scope.tagName === 'DIALOG') {
          scope.querySelector<HTMLElement>('[data-couch-back]')?.click()
          return
        }
        if (send('tv-back', null)) return
        if (path.startsWith('/tv/game/') || path === '/tv/search') {
          const goBack = () => {
            if (router.history.length > 1) router.history.back()
            else void navigate({ to: '/tv' })
          }
          // D57: B plays the opening back into the card; without a motion it just goes back.
          if (
            !path.startsWith('/tv/game/') ||
            !closeGame(
              document.querySelector<HTMLElement>('.tv-details'),
              goBack,
            )
          )
            goBack()
        } else if (path !== '/tv' && path !== '/tv/') {
          void navigate({ to: '/tv' })
        }
        return
      }
      if (scope.tagName === 'DIALOG') return
      // LB and RB change the filters or the list of the screen you are on (C3).
      if (action === 'previous' || action === 'next') {
        send('tv-tab', action === 'next' ? 1 : -1)
        return
      }
      // LT and RT switch the top tabs (Home, Library, Store, Wishlist, Collections, Saves) on every
      // TV screen.
      if (action === 'pageUp' || action === 'pageDown') {
        playSound('tab')
        tvDock.show()
        const step = action === 'pageDown' ? 1 : -1
        const next = (tabOf(path) + step + TABS.length) % TABS.length
        void navigate({ to: TABS[next]![0] })
        return
      }
      // A flick of the right stick up or down jumps A–Z in the Library.
      if (action === 'jumpUp' || action === 'jumpDown') {
        send('tv-page', action === 'jumpDown' ? 1 : -1)
        return
      }
      if (action === 'search') {
        // View / Share / Create opens search unless the screen uses it.
        if (!send('tv-action', action) && path !== '/tv/search')
          void navigate({ to: '/tv/search' })
        return
      }
      if (send('tv-action', action)) return
      // Y on any focused game is Favorite; otherwise the screen's own button for the action.
      const gameId =
        action === 'favorite'
          ? (
              document.activeElement as HTMLElement | null
            )?.closest<HTMLElement>('[data-game-id]')?.dataset.gameId
          : undefined
      if (gameId) void toggleFavorite(gameId)
      else
        scope.querySelector<HTMLElement>(`[data-action="${action}"]`)?.click()
    }

    const controller = (event: Event) =>
      act((event as CustomEvent<Action>).detail)
    const editing = (target: EventTarget | null) =>
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
    const keydown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      const keys: Record<string, Action> = {
        ArrowUp: 'up',
        ArrowDown: 'down',
        ArrowLeft: 'left',
        ArrowRight: 'right',
        Escape: 'back',
      }
      // F and / stand in for Y (Favorite) and View (Search) without a controller.
      if (
        (event.key === 'f' || event.key === 'F' || event.key === '/') &&
        !editing(event.target)
      ) {
        event.preventDefault()
        if (!event.repeat) act(event.key === '/' ? 'search' : 'favorite')
        return
      }
      if ((event.key === 'm' || event.key === 'M') && !editing(event.target)) {
        event.preventDefault()
        if (!event.repeat) startHold(true)
        return
      }
      const action = keys[event.key]
      if (
        !editing(event.target) &&
        event.repeat &&
        (event.key === 'Enter' || event.key === ' ')
      ) {
        event.preventDefault()
        return
      }
      if (action && (!editing(event.target) || action === 'back')) {
        event.preventDefault()
        event.stopPropagation()
        if (isDirection(action) || !event.repeat) act(action)
      }
    }
    const keyup = (event: KeyboardEvent) => {
      if (event.key === 'm' || event.key === 'M') endHold('quick')
    }
    const remember = () => {
      lastFocus.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null
    }
    const restore = () => {
      if (lastFocus.current?.isConnected)
        lastFocus.current.focus({ preventScroll: true })
    }
    window.addEventListener(ACTION_EVENT, controller)
    window.addEventListener('keydown', keydown, true)
    window.addEventListener('keyup', keyup, true)
    window.addEventListener('blur', remember)
    window.addEventListener('focus', restore)
    return () => {
      if (hold.current) {
        window.clearTimeout(hold.current.timer)
        cancelAnimationFrame(hold.current.frame)
        hold.current = null
      }
      window.removeEventListener(ACTION_EVENT, controller)
      window.removeEventListener('keydown', keydown, true)
      window.removeEventListener('keyup', keyup, true)
      window.removeEventListener('blur', remember)
      window.removeEventListener('focus', restore)
    }
  }, [
    active,
    navigate,
    path,
    router,
    settings.bindingsJson,
    pads,
    toggleFavorite,
  ])

  // D83: when one big page is replaced by another, the page that is leaving stays as a copy, taken before the page
  // changes, and fades out before the new one comes in (slideTab, below).
  useEffect(() => {
    return router.subscribe('onBeforeNavigate', (event) => {
      const from = event.fromLocation?.pathname
      const to = event.toLocation.pathname
      if (!from || !event.pathChanged) return
      if (pageOf(from) < 0 || pageOf(to) < 0 || pageOf(from) === pageOf(to))
        return
      leavePage(document.querySelector<HTMLElement>('.tv-main'))
    })
  }, [router])

  // A game removed on its own page: back to the screen it was opened from, on the next game.
  const leaveGame = useLeaveTvGame()
  useEffect(
    () =>
      onTvGameGone((id) => {
        const next = keptGameGone(id)
        for (const [screen, game] of remembered.current)
          if (game === id)
            if (next) remembered.current.set(screen, next)
            else remembered.current.delete(screen)
      }),
    [],
  )

  const current = tabOf(path)
  // D66 (9): changing page (LT / RT or a press) slides the new page in from the side you moved
  // towards and glides the pill; the direction follows the order of the top bar.
  const lastPage = useRef(pageOf(path))
  useLayoutEffect(() => {
    const before = lastPage.current
    const now = pageOf(path)
    lastPage.current = now
    if (before >= 0 && now >= 0 && before !== now)
      slideTab(
        null,
        document.querySelector<HTMLElement>('.tv-main'),
        now > before ? 1 : -1,
      )
  }, [path])
  const tabs = useRef<HTMLElement | null>(null)
  const lastTab = useRef<{ index: number; tab: HTMLElement | null } | null>(
    null,
  )
  useLayoutEffect(() => {
    const onTab =
      !path.startsWith('/tv/game/') &&
      path !== '/tv/search' &&
      path !== '/tv/profile'
    const nav = tabs.current
    const tab = nav?.querySelector<HTMLElement>('[aria-current="page"]') ?? null
    const before = lastTab.current
    if (onTab && before && before.index !== current) {
      if (nav && tab && before.tab?.isConnected)
        void glidePill(nav, rectOfElement(before.tab), rectOfElement(tab), tab)
    }
    // The previous tab's rectangle is read now, before the next change moves things.
    lastTab.current = onTab ? { index: current, tab } : null
  }, [current, path])
  const accountName = profile.kind === 'local' ? 'This PC' : profile.name
  const myName = mine?.name ?? accountName
  return (
    <>
      <GlassBackdrop tv />
      <TvCanvas>
        <div
          className="tv-shell"
          data-couch-scope
          data-tv-scope
          data-topbar={topBar}
        >
          <header
            className={topBar === 'icons' ? 'tv-top tv-top--dock' : 'tv-top'}
            inert={
              menu !== null ||
              properties !== null ||
              rating !== null ||
              picking !== null ||
              asking
            }
          >
            {path.startsWith('/tv/game/') ? (
              <span className="tv-top__back">
                {pad ? (
                  <PadKey model={glyphs.model} button="east" />
                ) : (
                  <span className="tv-key tv-key--keyboard">Esc</span>
                )}
                Back
              </span>
            ) : topBar === 'icons' ? (
              <TvDock
                tabs={[
                  ...TABS.map(([to, label]) => ({ to, label })),
                  { to: '/tv/search', label: 'Search' },
                ]}
                current={
                  path === '/tv/search'
                    ? TABS.length
                    : path.startsWith('/tv/game/') || path === '/tv/profile'
                      ? -1
                      : current
                }
              />
            ) : (
              <nav className="tv-tabs" aria-label="Shadow Mode" ref={tabs}>
                {TABS.map(([to, label], index) => (
                  <Link
                    key={to}
                    to={to}
                    activeOptions={{ exact: true }}
                    className="tv-tab"
                    aria-current={
                      index === current &&
                      !path.startsWith('/tv/game/') &&
                      path !== '/tv/search' &&
                      path !== '/tv/profile'
                        ? 'page'
                        : undefined
                    }
                  >
                    {label}
                  </Link>
                ))}
              </nav>
            )}
            <div className="tv-top__end">
              <Link
                to="/tv/search"
                className="tv-round tv-top__search"
                aria-label="Search"
                aria-current={path === '/tv/search' ? 'page' : undefined}
                onClick={(event) => {
                  // On the Store, Search is the Store's own (it asks the screen, which opens it).
                  if (path !== '/tv/store') return
                  event.preventDefault()
                  emitAction('search')
                }}
              >
                <svg
                  aria-hidden="true"
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="M20 20l-3.5-3.5" />
                </svg>
              </Link>
              {badge ? (
                <span className={`tv-badge tv-badge--${badge.tone}`}>
                  <span className="tv-badge__dot" aria-hidden="true" />
                  {badge.text}
                </span>
              ) : null}
              <Link
                to="/tv/profile"
                className="tv-avatar"
                aria-label={`${myName}, your profile`}
                aria-current={path === '/tv/profile' ? 'page' : undefined}
              >
                <ProfileAvatar
                  profile={mine}
                  fallbackName={accountName}
                  className="tv-avatar__picture"
                />
                <PlusBadge state={profile} />
              </Link>
              <span className="tv-clock">{clock}</span>
            </div>
          </header>
          {banner ? (
            <div
              className={`tv-banner tv-banner--${banner.kind}`}
              role={banner.kind === 'problem' ? 'alert' : 'status'}
            >
              <b>{banner.title}</b>
              {banner.detail ? <span> · {banner.detail}</span> : null}
              {banner.actions?.length ? (
                <span className="tv-banner__more">
                  <ActionKey action="menu" /> Options
                </span>
              ) : null}
            </div>
          ) : null}
          <main
            className="tv-main"
            inert={
              menu !== null ||
              properties !== null ||
              rating !== null ||
              picking !== null ||
              asking
            }
          >
            <HintSlotContext.Provider value={hintBar}>
              <Outlet />
            </HintSlotContext.Provider>
          </main>
          <div className="tv-hintbar" ref={setHintBar} />
          <RateHost tv />
          <ArtworkHost tv />
          {properties ? (
            <PropertiesDialog
              tv
              game={properties}
              revision={0}
              onClose={() => tvProperties.close()}
              onRemove={
                unlinked(properties)
                  ? () =>
                      void removeFromLibraryTv(properties, queryClient).then(
                        (removed) => {
                          if (!removed) return
                          tvProperties.close()
                          leaveGame(properties.id)
                        },
                      )
                  : undefined
              }
            />
          ) : null}
          <PadGoneCard />
          <HoldRing
            state={holdRing}
            ms={HOLD_MS}
            onIdle={() => setHoldRing('idle')}
          />
          {menu === 'quick' ? (
            <QuickMenu
              game={tvFocus.get()}
              onClose={() => setMenu(null)}
              onPower={() => setMenu('power')}
              holdHint={ui.holdPowerMenu}
            />
          ) : null}
          {menu === 'power' ? (
            <PowerMenu onClose={() => setMenu(null)} />
          ) : null}
          <TvToasts />
          <TvModalHost />
        </div>
      </TvCanvas>
    </>
  )
}
