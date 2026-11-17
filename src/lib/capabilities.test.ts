import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

/**
 * Screens refresh on the backend's change events instead of polling (app-events.ts). If the
 * window may not listen to events, the page silently falls back to polling every second or two,
 * so the capability is checked here. Nothing else is granted to the page.
 */
it('lets the main window listen to backend events, and nothing more', () => {
  const capability = JSON.parse(
    readFileSync(
      resolve(__dirname, '../../src-tauri/capabilities/main.json'),
      'utf8',
    ),
  ) as { windows: string[]; permissions: string[] }
  expect(capability.windows).toEqual(['main'])
  expect(capability.permissions.sort()).toEqual([
    'core:event:allow-listen',
    'core:event:allow-unlisten',
  ])
})
