import type { Pad } from './input'

/** Which hint set a pad gets (D27). Shapes are our own drawings; no console logos. */
export type PadFamily = 'playstation' | 'xbox' | 'generic'

/** Standard-mapping buttons, by their role. */
export type PadButton =
  | 'south'
  | 'east'
  | 'west'
  | 'north'
  | 'leftBumper'
  | 'rightBumper'
  | 'leftTrigger'
  | 'rightTrigger'
  | 'view'
  | 'menu'

const STANDARD: PadButton[] = [
  'south',
  'east',
  'west',
  'north',
  'leftBumper',
  'rightBumper',
  'leftTrigger',
  'rightTrigger',
  'view',
  'menu',
]

/** The role of a standard-mapping button index, if it has one. */
export function buttonRole(index: number): PadButton | null {
  return STANDARD[index] ?? null
}

function product(id: string) {
  const vendor = /vendor:\s*([0-9a-f]{4})/i.exec(id)?.[1]?.toLowerCase()
  const productId = /product:\s*([0-9a-f]{4})/i.exec(id)?.[1]?.toLowerCase()
  return { vendor, productId }
}

export function padFamily(pad: Pick<Pad, 'id' | 'mapping'> | undefined) {
  if (!pad) return 'generic' as PadFamily
  const { vendor } = product(pad.id)
  if (vendor === '054c' || /sony|dualshock|dualsense|playstation/i.test(pad.id))
    return 'playstation' as PadFamily
  return 'xbox' as PadFamily
}

/**
 * A friendly name, never the raw device id. Wired or wireless is not shown: the browser does not
 * report it reliably ("Wireless Controller" is part of the DualSense's product name).
 */
export function padName(pad: Pick<Pad, 'id' | 'mapping'> | undefined) {
  if (!pad) return null
  const { vendor, productId } = product(pad.id)
  if (vendor === '054c' || /sony|dualshock|dualsense/i.test(pad.id)) {
    if (productId === '0df2' || /edge/i.test(pad.id)) return 'DualSense Edge'
    if (productId === '0ce6' || /dualsense/i.test(pad.id))
      return 'DualSense Wireless Controller'
    if (
      productId === '05c4' ||
      productId === '09cc' ||
      productId === '0ba0' ||
      /dualshock|wireless controller/i.test(pad.id)
    )
      return 'DualShock 4'
    return 'PlayStation controller'
  }
  if (vendor === '045e' || /xbox|xinput/i.test(pad.id)) return 'Xbox Controller'
  return 'Controller'
}

const PLAYSTATION: Record<PadButton, string> = {
  south: 'Cross',
  east: 'Circle',
  west: 'Square',
  north: 'Triangle',
  leftBumper: 'L1',
  rightBumper: 'R1',
  leftTrigger: 'L2',
  rightTrigger: 'R2',
  view: 'Create',
  menu: 'Options',
}
const XBOX: Record<PadButton, string> = {
  south: 'A',
  east: 'B',
  west: 'X',
  north: 'Y',
  leftBumper: 'LB',
  rightBumper: 'RB',
  leftTrigger: 'LT',
  rightTrigger: 'RT',
  view: 'View',
  menu: 'Menu',
}

/** The button's name for screen readers and plain text. */
export function buttonName(family: PadFamily, button: PadButton) {
  return (family === 'playstation' ? PLAYSTATION : XBOX)[button]
}
