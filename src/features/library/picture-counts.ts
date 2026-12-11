import { useEffect, useRef } from 'react'
import { useQueries } from '@tanstack/react-query'
import { launchIpc } from '@/lib/launch-ipc'
import { artworkQuery } from './artwork-query'

/**
 * Says (in the console and in the program's log, as numbers only) how many of the pictures a screen asked for by
 * address arrived through the app's own picture cache, once they have all answered. The tiles ask for the same
 * pictures under the same keys, so this adds no request.
 */
export function usePictureCounts(what: string, urls: (string | null)[]) {
  const wanted = [...new Set(urls.filter((url): url is string => Boolean(url)))]
  const results = useQueries({
    queries: wanted.map((url) => artworkQuery(null, url)),
  })
  const settled =
    wanted.length > 0 && results.every((one) => one.isSuccess || one.isError)
  const loaded = results.filter((one) => one.isSuccess).length
  const said = useRef('')
  const key = wanted.join('|')
  useEffect(() => {
    if (!settled || said.current === key) return
    said.current = key
    console.info(`[${what}] pictures loaded: ${loaded} of ${wanted.length}`)
    void launchIpc.trace(what, loaded, wanted.length).catch(() => undefined)
  }, [settled, key, loaded, wanted.length, what])
}
