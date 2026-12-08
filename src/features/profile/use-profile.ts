import { useQuery, useQueryClient } from '@tanstack/react-query'
import { profileIpc, type ProfileView } from '@/lib/profile-ipc'

/** The person's profile: their name, picture, banner, showcase and numbers. Local to this PC. */
export function useProfile() {
  return useQuery({
    queryKey: ['profile'],
    queryFn: profileIpc.get,
    retry: false,
    staleTime: 15_000,
  })
}

/** What a change answers is the whole profile: it becomes the current one at once. */
export function useKeepProfile() {
  const client = useQueryClient()
  return (view: ProfileView | null | undefined) => {
    if (view) client.setQueryData(['profile'], view)
  }
}
