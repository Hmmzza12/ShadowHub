import type { QueryClient } from '@tanstack/react-query'
import { toasts } from '@/features/feedback/toast-queue'
import { carryStart, dropInto, springBack } from '@/features/motion/pack-3'
import {
  collectionsIpc,
  COLLECTIONS_QUERY_KEY,
  LIBRARY_COUNTS_QUERY_KEY,
} from '@/lib/collections-ipc'

/** How far the pointer must move before a press becomes a drag (a click stays a click). */
const START_PX = 8

/**
 * D66 (27), desktop: press a cover and drag it onto a collection in the sidebar. The cover follows the
 * pointer, the collection under it lights up, and on drop the cover shrinks into it and its count
 * ticks +1. Let go anywhere else and it springs back. The keyboard way stays the Collections menu
 * on the game's page. Only a mouse starts it; a press that does not move is an ordinary click.
 */
export function startCoverDrag(
  down: { clientX: number; clientY: number },
  game: { id: string; title: string },
  art: HTMLElement,
  client: QueryClient,
) {
  const home = art.getBoundingClientRect()
  let ghost: HTMLElement | null = null
  let over: HTMLElement | null = null

  const light = (next: HTMLElement | null) => {
    if (next === over) return
    over?.removeAttribute('data-drop')
    next?.setAttribute('data-drop', 'over')
    over = next
  }
  const move = (event: PointerEvent) => {
    if (!ghost) {
      if (
        Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) <
        START_PX
      )
        return
      ghost = art.cloneNode(true) as HTMLElement
      ghost.classList.add('sh-carry')
      ghost.style.width = `${home.width}px`
      ghost.style.height = `${home.height}px`
      document.body.appendChild(ghost)
      carryStart(ghost)
      // The click that would follow this drag must not select or open the game.
      window.addEventListener('click', (click) => click.stopPropagation(), {
        capture: true,
        once: true,
      })
    }
    ghost.style.left = `${event.clientX - home.width / 2}px`
    ghost.style.top = `${event.clientY - home.height / 2}px`
    light(
      document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>('[data-collection-id]') ?? null,
    )
  }
  const up = () => {
    document.removeEventListener('pointermove', move)
    document.removeEventListener('pointerup', up)
    document.removeEventListener('pointercancel', up)
    const flying = ghost
    const target = over
    light(null)
    if (!flying) return
    const id = target?.dataset.collectionId
    if (!target || !id) {
      void springBack(flying, { x: home.left, y: home.top })
      return
    }
    void dropInto(flying, { x: home.left, y: home.top }, target, () => {
      void collectionsIpc
        .addGames(id, [game.id])
        .then((collection) => {
          toasts.done({
            title: 'Added to collection',
            detail: `${game.title} · ${collection.name}`,
          })
        })
        .catch(() => {
          toasts.done({
            title: 'Could not add to the collection',
            detail: game.title,
          })
        })
        .finally(() => {
          void client.invalidateQueries({ queryKey: COLLECTIONS_QUERY_KEY })
          void client.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
          void client.invalidateQueries({
            queryKey: ['collections', 'of-game', game.id],
          })
        })
    })
  }
  document.addEventListener('pointermove', move)
  document.addEventListener('pointerup', up)
  document.addEventListener('pointercancel', up)
}
