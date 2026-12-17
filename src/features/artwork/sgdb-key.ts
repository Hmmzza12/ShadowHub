import { useMutation, useQueryClient } from '@tanstack/react-query'
import { artPickerIpc } from '@/lib/art-picker-ipc'
import { KEYS_QUERY } from '@/lib/key-ipc'

/**
 * The one SteamGridDB key flow, shared by Settings › Metadata & artwork and the artwork picker: the key is
 * checked with SteamGridDB before it is saved (a refused key is never saved), and everything that shows the
 * key's state is asked again afterwards.
 */
export function useSgdbKeySave(onSaved?: (checked: boolean) => void) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (key: string) => artPickerIpc.sgdbSaveKey(key),
    onSuccess: (result) => {
      void client.invalidateQueries({ queryKey: ['sgdb'] })
      void client.invalidateQueries({ queryKey: KEYS_QUERY })
      void client.invalidateQueries({ queryKey: ['metadata-settings'] })
      onSaved?.(result.checked)
    },
  })
}

export function useSgdbKeyRemove(onRemoved?: () => void) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: artPickerIpc.sgdbRemoveKey,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['sgdb'] })
      void client.invalidateQueries({ queryKey: KEYS_QUERY })
      void client.invalidateQueries({ queryKey: ['metadata-settings'] })
      onRemoved?.()
    },
  })
}
