import { describe, expect, it } from 'vitest'
import { limiter } from './limit'

describe('limiter', () => {
  it('never runs more than the limit at once and keeps the order', async () => {
    const run = limiter(3)
    let active = 0
    let peak = 0
    const started: number[] = []
    const task = (n: number) =>
      run(async () => {
        started.push(n)
        active += 1
        peak = Math.max(peak, active)
        await new Promise((resolve) => setTimeout(resolve, 5))
        active -= 1
        return n * 2
      })
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, n) => task(n)),
    )
    expect(results).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18])
    expect(peak).toBe(3)
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('keeps going after a task fails', async () => {
    const run = limiter(1)
    const failing = run(() => Promise.reject(new Error('no')))
    const after = run(async () => 'ok')
    await expect(failing).rejects.toThrow('no')
    await expect(after).resolves.toBe('ok')
  })
})
