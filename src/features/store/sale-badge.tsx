import { useEffect, useRef } from 'react'
import { countDiscount } from '@/features/motion/pack-2'

/**
 * D66 (18): a Store card's discount counts from −0% to the real value (600 ms) when the card appears.
 * It always renders the real value first, so with motion off nothing differs.
 */
export function SaleBadge({ percent }: { percent: number }) {
  const node = useRef<HTMLSpanElement>(null)
  const played = useRef(false)
  useEffect(() => {
    if (played.current || !node.current) return
    played.current = true
    void countDiscount(node.current, percent)
    // Once, for the value the card appeared with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return <span ref={node}>{`−${percent}%`}</span>
}
