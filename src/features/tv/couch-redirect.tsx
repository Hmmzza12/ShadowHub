import { Navigate, useParams } from '@tanstack/react-router'

/** Old Couch mode game links open the TV details page. */
export function CouchGameRedirect() {
  const { gameId } = useParams({ strict: false }) as { gameId: string }
  return <Navigate to="/tv/game/$gameId" params={{ gameId }} replace />
}
