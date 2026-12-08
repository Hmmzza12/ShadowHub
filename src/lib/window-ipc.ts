import { invoke } from '@tauri-apps/api/core'

/** The app's own title bar (D35) drives the frameless window through app commands. */
export const windowIpc = {
  minimize: () => invoke<void>('window_minimize'),
  /** Returns the new maximized state. */
  toggleMaximize: () => invoke<boolean>('window_toggle_maximize'),
  isMaximized: () => invoke<boolean>('window_is_maximized'),
  close: () => invoke<void>('window_close'),
  startDrag: () => invoke<void>('window_start_drag'),
  /** D65: Windows 11's Mica through the window (Glass's "My desktop"); answers whether it is on. */
  setBackdrop: (on: boolean) => invoke<boolean>('window_set_backdrop', { on }),
  /** TV power menu (D2): sleep, or restart / shut down after asking again. */
  power: (action: 'sleep' | 'restart' | 'shutdown') =>
    invoke<void>('power_action', { action }),
}
