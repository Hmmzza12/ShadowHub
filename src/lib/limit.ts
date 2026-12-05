/**
 * Runs at most `max` tasks at once; the rest wait their turn, in order. Used so a screen full of
 * artwork asks the program for four images at a time instead of all at once.
 */
export function limiter(max: number) {
  let active = 0
  const waiting: (() => void)[] = []
  const next = () => {
    while (active < max && waiting.length > 0) {
      active += 1
      waiting.shift()!()
    }
  }
  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      waiting.push(() => {
        void task()
          .then(resolve, reject)
          .finally(() => {
            active -= 1
            next()
          })
      })
      next()
    })
}
