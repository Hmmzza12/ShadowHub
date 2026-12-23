import { useNavigate, useRouter } from '@tanstack/react-router'
import { backLocation, gameOrigin } from '@/features/navigation/game-origin'

/**
 * A game was hidden or removed. From its own page the way goes back to the view it was opened from (its list, filter
 * and search); anywhere else the person stays exactly where they are.
 */
export function useLeaveGame() {
  const navigate = useNavigate()
  const router = useRouter()
  return () => {
    if (!router.state.location.pathname.startsWith('/game/')) return
    const target = backLocation(gameOrigin.get())
    void navigate({
      to: target.pathname as never,
      search: target.search as never,
    })
  }
}
