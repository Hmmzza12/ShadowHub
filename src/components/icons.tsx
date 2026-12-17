import type { ReactNode, SVGProps } from 'react'

/**
 * The SHADOW HUB icon set (D58, board 52): 24 x 24, stroke currentColor 1.75, round caps and joins,
 * drawn inline (no icon font, no dependency). The paths are exactly the ones in
 * shadow-hub-icons.json; a few dots set their own stroke width.
 *
 * An icon beside text is decoration (hidden from assistive technology). On its own it needs a
 * name: pass `label`, which is both its accessible name and its tooltip.
 */
const PATHS = {
  grid: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.6" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.6" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  star: (
    <>
      <path d="M12 3.6l2.55 5.2 5.7.82-4.12 4.02.97 5.68L12 16.64l-5.1 2.68.97-5.68L3.75 9.62l5.7-.82z" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v10" />
      <path d="M8 10.5l4 4 4-4" />
      <path d="M4.5 15.5V18a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2.5" />
    </>
  ),
  bag: (
    <>
      <path d="M5.5 8.5h13l-.9 10.6a1.6 1.6 0 0 1-1.6 1.4H8a1.6 1.6 0 0 1-1.6-1.4z" />
      <path d="M9 10.5V7a3 3 0 0 1 6 0v3.5" />
    </>
  ),
  heart: (
    <>
      <path d="M12 19.8s-7.2-4.4-7.2-10a4.1 4.1 0 0 1 7.2-2.7 4.1 4.1 0 0 1 7.2 2.7c0 5.6-7.2 10-7.2 10z" />
    </>
  ),
  chart: (
    <>
      <path d="M4 20.5h16" />
      <rect x="5.5" y="11" width="3" height="6.5" rx=".9" />
      <rect x="10.5" y="5.5" width="3" height="12" rx=".9" />
      <rect x="15.5" y="8.5" width="3" height="9" rx=".9" />
    </>
  ),
  moon: (
    <>
      <path d="M18.8 14.6A7.6 7.6 0 0 1 9.4 5.2 7.6 7.6 0 1 0 18.8 14.6z" />
      <path d="M16.5 3.5v3M15 5h3" />
    </>
  ),
  list: (
    <>
      <path d="M9 7h11M9 12h11M9 17h7" />
      <path d="M4.8 7h.01M4.8 12h.01M4.8 17h.01" strokeWidth="2.6" />
    </>
  ),
  playc: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M10.2 8.7l5 3.3-5 3.3z" />
    </>
  ),
  check: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.3 12.3l2.5 2.5 5-5.2" />
    </>
  ),
  pad: (
    <>
      <path d="M7.6 7.5h8.8a4.4 4.4 0 0 1 4.2 5.7l-1.05 3.45a2.2 2.2 0 0 1-3.75.85L14 15.5h-4l-1.8 2a2.2 2.2 0 0 1-3.75-.85L3.4 13.2A4.4 4.4 0 0 1 7.6 7.5z" />
      <path d="M8 10.3v3.2M6.4 11.9h3.2" />
      <path d="M15.4 11h.01M17.2 12.8h.01" strokeWidth="2.4" />
    </>
  ),
  stack: (
    <>
      <rect x="4" y="9" width="16" height="11" rx="2" />
      <path d="M6.5 6h11M9 3h6" />
    </>
  ),
  plus: (
    <>
      <path d="M12 5v14M5 12h14" />
    </>
  ),
  eyeoff: (
    <>
      <path d="M3.5 12s3-6 8.5-6c1.5 0 2.8.4 3.9 1M20.5 12s-3 6-8.5 6c-1.5 0-2.8-.4-3.9-1" />
      <path d="M9.9 14.1a3 3 0 0 1 4.2-4.2" />
      <path d="M4.5 4.5l15 15" />
    </>
  ),
  gear: (
    <>
      <circle cx="12" cy="12" r="2.8" />
      <circle cx="12" cy="12" r="6.2" />
      <path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M5.5 18.5l2.1-2.1M16.4 7.6l2.1-2.1" />
    </>
  ),
  tv: (
    <>
      <rect x="3" y="5" width="18" height="12" rx="2" />
      <path d="M8.5 20.5h7" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4 4" />
    </>
  ),
  menu: (
    <>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </>
  ),
  pin: (
    <>
      <path d="M9.2 4h5.6l-.9 5 3.1 3v1.6H7V12l3.1-3z" />
      <path d="M12 13.6V20.5" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3.5l7 2.8v5.1c0 4.3-3 7.6-7 9.1-4-1.5-7-4.8-7-9.1V6.3z" />
      <path d="M9 12l2.1 2.1L15.2 10" />
    </>
  ),
  palette: (
    <>
      <path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.2 0 1.8-.8 1.8-1.7 0-1.3-1.3-1.6-1.3-2.8 0-1 .8-1.6 1.8-1.6h2.2a4 4 0 0 0 4-4c0-3.8-3.8-6.9-8.5-6.9z" />
      <path d="M7.6 11.6h.01M9.4 7.8h.01M14 7.2h.01" strokeWidth="2.4" />
    </>
  ),
  folder: (
    <>
      <path d="M3.5 7.5a2 2 0 0 1 2-2h3.8l2 2h7.2a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
    </>
  ),
  play: (
    <>
      <path d="M8 5.5v13l10.5-6.5z" />
    </>
  ),
  speaker: (
    <>
      <path d="M4.5 9.5h3L12 5.5v13l-4.5-4h-3z" />
      <path d="M15.5 9.2a4 4 0 0 1 0 5.6M18 6.6a7.6 7.6 0 0 1 0 10.8" />
    </>
  ),
  keyboard: (
    <>
      <rect x="3" y="6.5" width="18" height="11" rx="2" />
      <path
        d="M7 10.2h.01M10 10.2h.01M13 10.2h.01M16.9 10.2h.01"
        strokeWidth="2.3"
      />
      <path d="M8 14h8" />
    </>
  ),
  layers: (
    <>
      <path d="M12 4l8.5 4.3L12 12.6 3.5 8.3z" />
      <path d="M3.5 12.2l8.5 4.3 8.5-4.3" />
      <path d="M3.5 16.1l8.5 4.3 8.5-4.3" />
    </>
  ),
  cloud: (
    <>
      <path d="M7.2 18.5h9.9a3.9 3.9 0 0 0 .5-7.8 5.5 5.5 0 0 0-10.6-1.1 4.5 4.5 0 0 0 .2 8.9z" />
    </>
  ),
  link: (
    <>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
    </>
  ),
  card: (
    <>
      <rect x="3" y="5.5" width="18" height="13" rx="2" />
      <path d="M3 10h18M7 15h3" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8.5" r="3.8" />
      <path d="M4.5 20c.8-3.6 3.8-5.8 7.5-5.8s6.7 2.2 7.5 5.8" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="10" rx="2" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
    </>
  ),
  image: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <circle cx="9" cy="10" r="1.8" />
      <path d="M20.5 15.5l-4.5-4.5-9 8.5" />
    </>
  ),
  chip: (
    <>
      <rect x="6.5" y="6.5" width="11" height="11" rx="1.6" />
      <path d="M9.5 3v3.5M14.5 3v3.5M9.5 17.5V21M14.5 17.5V21M3 9.5h3.5M3 14.5h3.5M17.5 9.5H21M17.5 14.5H21" />
    </>
  ),
  puzzle: (
    <>
      <path d="M10 5.5a2 2 0 0 1 4 0V6.5h4v4h-1a2 2 0 0 0 0 4h1v4h-4v-1a2 2 0 0 0-4 0v1H6v-4h1a2 2 0 0 0 0-4H6v-4h4z" />
    </>
  ),
  trophy: (
    <>
      <path d="M8 4.5h8v5a4 4 0 0 1-8 0z" />
      <path d="M8 6.5H5.2A2.6 2.6 0 0 0 8.4 10M16 6.5h2.8a2.6 2.6 0 0 1-3.2 3.5" />
      <path d="M12 13.5v3.5M8.5 20.5h7M9.5 17h5" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5" />
      <path d="M12 8h.01" strokeWidth="2.4" />
    </>
  ),
  drive: (
    <>
      <rect x="3" y="13" width="18" height="7" rx="2" />
      <path d="M5 13l2.5-7.5h9L19 13" />
      <path d="M16.5 16.5h.01" strokeWidth="2.4" />
    </>
  ),
  restore: (
    <>
      <path d="M4 5v5h5" />
      <path d="M4.7 14a8 8 0 1 0 1.9-8.2L4 10" />
    </>
  ),
  swap: (
    <>
      <path d="M4 8.5h15l-3.5-3.5" />
      <path d="M20 15.5H5l3.5 3.5" />
    </>
  ),
  back: (
    <>
      <path d="M14.5 6l-6 6 6 6" />
    </>
  ),
  dots: (
    <>
      <path d="M6 12h.01M12 12h.01M18 12h.01" strokeWidth="2.6" />
    </>
  ),
  power: (
    <>
      <path d="M12 3.5v8" />
      <path d="M7 6.5a7.5 7.5 0 1 0 10 0" />
    </>
  ),
  folderopen: (
    <>
      <path d="M3.5 18V7.5a2 2 0 0 1 2-2h3.8l2 2h6.2a2 2 0 0 1 2 2V11" />
      <path d="M3.5 18l2.3-6.1a1.5 1.5 0 0 1 1.4-1H20a1 1 0 0 1 .95 1.3L19 18.2a1.5 1.5 0 0 1-1.4 1H5a1.5 1.5 0 0 1-1.5-1.2z" />
    </>
  ),
} satisfies Record<string, ReactNode>

export type IconName = keyof typeof PATHS

export function Icon({
  name,
  size = 18,
  label,
  ...rest
}: {
  name: IconName
  size?: number
  /** The icon's name and tooltip, for an icon that stands alone. */
  label?: string
} & Omit<SVGProps<SVGSVGElement>, 'name' | 'children' | 'width' | 'height'>) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
      {...rest}
    >
      {label ? <title>{label}</title> : null}
      {PATHS[name]}
    </svg>
  )
}
