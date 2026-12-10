import { Icon } from '@/components/icons'
import { cn } from '@/lib/utils'
import battlenet from 'simple-icons/icons/battledotnet.svg?raw'
import ea from 'simple-icons/icons/ea.svg?raw'
import epic from 'simple-icons/icons/epicgames.svg?raw'
import gog from 'simple-icons/icons/gogdotcom.svg?raw'
import itch from 'simple-icons/icons/itchdotio.svg?raw'
import steam from 'simple-icons/icons/steam.svg?raw'
import ubisoft from 'simple-icons/icons/ubisoft.svg?raw'
import './store-mark.css'

/**
 * D87: a store's own mark. The rule against brand logos is lifted for STORES only; console logos stay out
 * (DESIGN.md). The marks are the official ones from the Simple Icons package, drawn exactly as supplied,
 * in one colour (the text colour around them), never recoloured or redrawn. A store the package has no mark
 * for (Xbox: it was removed from the package), and the places a game can come from that are not stores,
 * get a letter. The store's name is the tooltip.
 */
interface Mark {
  name: string
  /** The `d` of the package's one `<path>` on its 24 px grid. */
  path?: string
  letter: string
}

/** Every Simple Icons file is a single `<path d="…">` on a 24 × 24 grid. */
const pathOf = (svg: string) => /\sd="([^"]+)"/.exec(svg)?.[1]

const MARKS = new Map<string, Mark>([
  ['steam', { name: 'Steam', path: pathOf(steam), letter: 'S' }],
  ['epic', { name: 'Epic Games Store', path: pathOf(epic), letter: 'E' }],
  ['gog', { name: 'GOG', path: pathOf(gog), letter: 'G' }],
  ['ubisoft', { name: 'Ubisoft Connect', path: pathOf(ubisoft), letter: 'U' }],
  ['ea', { name: 'EA app', path: pathOf(ea), letter: 'EA' }],
  ['xbox', { name: 'Xbox / Microsoft Store', letter: 'X' }],
  ['battle-net', { name: 'Battle.net', path: pathOf(battlenet), letter: 'B' }],
  ['itch', { name: 'itch.io', path: pathOf(itch), letter: 'I' }],
  ['folder', { name: 'Game folders', letter: 'F' }],
  ['manual', { name: 'Added by you', letter: 'A' }],
])

/**
 * The key of a source's mark from its type id ("steam") or its instance id ("steam-local", "epic-main": a type
 * id and a suffix, shortened here until it is a type), or null when it is none we know.
 */
function markKey(source: string | null | undefined): string | null {
  let key = (source ?? '').toLowerCase()
  while (key) {
    if (MARKS.has(key) || key === 'emulation') return key
    const cut = key.lastIndexOf('-')
    if (cut < 0) return null
    key = key.slice(0, cut)
  }
  return null
}

export function StoreMark({
  source,
  label,
  className,
}: {
  /** The source's type id or instance id. */
  source: string | null | undefined
  /** The store's name as the person's library calls it; the tooltip. */
  label?: string | null
  className?: string
}) {
  const key = markKey(source)
  const mark = key ? MARKS.get(key) : undefined
  const name = label?.trim() || mark?.name || 'Store'
  const letter = mark?.letter ?? (name.slice(0, 1).toLocaleUpperCase() || '?')
  return (
    <span
      className={cn('sh-storemark', className)}
      data-store={key ?? 'other'}
      role="img"
      aria-label={name}
      title={name}
    >
      {mark?.path ? (
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d={mark.path} />
        </svg>
      ) : key === 'emulation' ? (
        <Icon name="pad" size={16} aria-hidden="true" />
      ) : (
        <b aria-hidden="true" data-long={letter.length > 1 || undefined}>
          {letter}
        </b>
      )}
    </span>
  )
}
