import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { defaultUiPreferences, uiIpc, type UiPreferences } from '@/lib/ui-ipc'

export const UI_PREFERENCES_KEY = ['ui-preferences'] as const

/** Reads this PC's interface preferences; null data means the defaults are in use. */
export function useUiPreferencesQuery() {
  return useQuery({
    queryKey: UI_PREFERENCES_KEY,
    queryFn: uiIpc.get,
    retry: false,
  })
}

/**
 * This PC's interface preferences, with an update that shows the change at once and puts the
 * old value back if saving fails (the page says so next to the setting).
 */
export function useUiPreferences() {
  const queryClient = useQueryClient()
  const query = useUiPreferencesQuery()
  const preferences = query.data ?? defaultUiPreferences
  const save = useMutation({
    mutationFn: uiIpc.save,
    onMutate: async (next: UiPreferences) => {
      await queryClient.cancelQueries({ queryKey: UI_PREFERENCES_KEY })
      const previous =
        queryClient.getQueryData<UiPreferences>(UI_PREFERENCES_KEY)
      queryClient.setQueryData(UI_PREFERENCES_KEY, next)
      return { previous }
    },
    onError: (_cause, _next, context) =>
      queryClient.setQueryData(UI_PREFERENCES_KEY, context?.previous),
    onSuccess: (saved) => queryClient.setQueryData(UI_PREFERENCES_KEY, saved),
  })
  return {
    preferences,
    isPending: query.isPending,
    isError: query.isError,
    saveError: save.isError ? saveMessage(save.error) : null,
    update: (changes: Partial<UiPreferences>) =>
      save.mutate({ ...preferences, ...changes }),
  }
}

export const DEVELOPER_OPTIONS_KEY = ['developer-options'] as const

/** Developer options (this PC only): off until turned on in Settings › System. */
export function useDeveloperOptions() {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: DEVELOPER_OPTIONS_KEY,
    queryFn: uiIpc.developerOptions,
    retry: false,
  })
  const save = useMutation({
    mutationFn: uiIpc.setDeveloperOptions,
    onMutate: (on: boolean) => {
      const previous = queryClient.getQueryData<boolean>(DEVELOPER_OPTIONS_KEY)
      queryClient.setQueryData(DEVELOPER_OPTIONS_KEY, on)
      return { previous }
    },
    onError: (_cause, _on, context) =>
      queryClient.setQueryData(DEVELOPER_OPTIONS_KEY, context?.previous),
  })
  return {
    on: query.data ?? false,
    set: (on: boolean) => save.mutate(on),
    saveError: save.isError ? saveMessage(save.error) : null,
  }
}

function saveMessage(cause: unknown) {
  return typeof cause === 'string' && cause.length > 0
    ? cause
    : 'That setting could not be saved. Try again.'
}
