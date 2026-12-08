import { useEffect, useRef } from 'react'
import { countUp } from './pack-1'

/**
 * D66 (7): a headline number that counts up to its value once, when the page opens (700 ms, a 90 ms
 * step between neighbours). Later changes of the value just show the new number. It always renders
 * the real value first, so with motion off (or before the count starts) nothing is ever wrong.
 */
export function CountUp({
  value,
  format = (amount) => String(amount),
  index = 0,
}: {
  value: number
  format?: (amount: number) => string
  index?: number
}) {
  const node = useRef<HTMLSpanElement>(null)
  const played = useRef(false)
  useEffect(() => {
    if (played.current || value <= 0) return
    played.current = true
    const text = node.current?.firstChild
    if (!text) return
    void countUp(
      value,
      (shown) => {
        // The text node belongs to React: only its data is written, and it ends on the true value.
        if (text.isConnected) text.nodeValue = format(shown)
      },
      { index },
    )
    // Played once for the value the page opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return <span ref={node}>{format(value)}</span>
}
