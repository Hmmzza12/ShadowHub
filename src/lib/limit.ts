/** What a task that left before it finished ends with. */
const left = () => new DOMException('Cancelled', 'AbortError')

export type Turn = {
  /** Aborted: a waiting task leaves the line, and a running one gives its place to the next at once. */
  signal?: AbortSignal
  /** Asked each time a place comes free: the lowest goes next, and equals go in the order they came. */
  rank?: () => number
}

/**
 * Runs at most `max` tasks at once; the rest wait their turn. Used so a screen full of artwork asks the
 * program for four images at a time instead of all at once.
 */
export function limiter(max: number) {
  let active = 0
  const waiting: { rank: () => number; start: () => void }[] = []
  const next = () => {
    while (active < max && waiting.length > 0) {
      let first = 0
      let lowest = waiting[0]!.rank()
      for (let i = 1; i < waiting.length && lowest > 0; i++) {
        const rank = waiting[i]!.rank()
        if (rank < lowest) {
          lowest = rank
          first = i
        }
      }
      waiting.splice(first, 1)[0]!.start()
    }
  }
  return <T>(
    task: () => Promise<T>,
    { signal, rank = () => 0 }: Turn = {},
  ): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (signal?.aborted) {
        reject(left())
        return
      }
      let held = false
      const leave = () => {
        signal?.removeEventListener('abort', onAbort)
        if (!held) return
        held = false
        active -= 1
        next()
      }
      const entry = {
        rank,
        start: () => {
          active += 1
          held = true
          // Inside a promise, so that a task that throws gives its place back too.
          new Promise<T>((done) => done(task()))
            .then(resolve, reject)
            .finally(leave)
        },
      }
      const onAbort = () => {
        const index = waiting.indexOf(entry)
        if (index >= 0) waiting.splice(index, 1)
        reject(left())
        leave()
      }
      signal?.addEventListener('abort', onAbort)
      waiting.push(entry)
      next()
    })
}
