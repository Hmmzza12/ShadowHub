import { listen } from '@tauri-apps/api/event'

/**
 * Files dropped on the window, with their full paths. Windows' own drops reach the page as Tauri events, not
 * as HTML drag events. Returns how to stop listening.
 */
export function onFileDrop(handlers: {
  over: (over: boolean) => void
  drop: (paths: string[]) => void
}): () => void {
  let stopped = false
  const stops: (() => void)[] = []
  const on = <T>(event: string, handler: (payload: T) => void) => {
    listen<T>(event, ({ payload }) => handler(payload))
      .then((stop) => {
        if (stopped) stop()
        else stops.push(stop)
      })
      // Outside the app (tests, a plain browser) there is nothing to listen to.
      .catch(() => undefined)
  }
  on('tauri://drag-enter', () => handlers.over(true))
  on('tauri://drag-leave', () => handlers.over(false))
  on<{ paths?: string[] }>('tauri://drag-drop', (payload) => {
    handlers.over(false)
    if (payload.paths?.length) handlers.drop(payload.paths)
  })
  return () => {
    stopped = true
    for (const stop of stops) stop()
  }
}
