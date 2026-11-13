import { useEffect, useState } from 'react'

/**
 * The buttons held down on one pad, read every frame while the caller is on screen (the
 * Controllers button test). Re-renders only when the set of held buttons changes.
 */
export function usePressed(index: number | null) {
  const [pressed, setPressed] = useState<number[]>([])
  useEffect(() => {
    if (index === null) return
    let frame = 0
    let last = ''
    const read = () => {
      const pad = navigator.getGamepads?.()[index]
      const down = pad
        ? pad.buttons.flatMap((button, i) => (button.pressed ? [i] : []))
        : []
      const key = down.join(',')
      if (key !== last) {
        last = key
        setPressed(down)
      }
      frame = requestAnimationFrame(read)
    }
    frame = requestAnimationFrame(read)
    return () => cancelAnimationFrame(frame)
  }, [index])
  return pressed
}
