import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getMotionConditions,
  setMotionConditions,
} from '@/features/motion/motion'
import { metadataIpc } from '@/lib/metadata-ipc'
import { playIpc } from '@/lib/ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'
import { playSound, resetSoundEngine, unlockSoundForTests } from './engine'
import { useSoundSync } from './use-sound-sync'

/** Howler stands in for the speaker: the rules are what these tests are about. */
vi.mock('howler', () => ({
  Howl: class {
    play() {
      return 1
    }
    rate() {}
    volume() {}
    stop() {}
    unload() {}
  },
  Howler: { volume() {} },
}))
vi.mock('@/assets/sounds/sprite.webm?inline', () => ({
  default: 'data:audio/webm;base64,AAAA',
}))

function Probe({ shadowMode }: { shadowMode: boolean }) {
  useSoundSync(shadowMode)
  return null
}

function show(shadowMode: boolean) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <Probe shadowMode={shadowMode} />
    </QueryClientProvider>,
  )
}

describe('what the sound engine and the motion guard are told (D66, D67)', () => {
  beforeEach(() => {
    resetSoundEngine()
    unlockSoundForTests()
    setMotionConditions({ gameRunning: false })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(uiIpc, 'get').mockResolvedValue({
      ...defaultUiPreferences,
      soundWhere: 'everywhere',
    })
    vi.spyOn(metadataIpc, 'details').mockRejectedValue('none')
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('a running game makes every motion moment instant and every sound silent', async () => {
    vi.spyOn(playIpc, 'statuses').mockResolvedValue([
      { id: 'r', gameId: 'g', state: 'running', startedAt: 1 } as never,
    ])
    show(true)
    await waitFor(() => expect(getMotionConditions().gameRunning).toBe(true))
    expect(playSound('select')).toBe(false)
  })

  it('with no game running, motion is allowed and sounds play where Settings says', async () => {
    vi.spyOn(playIpc, 'statuses').mockResolvedValue([])
    show(false)
    await waitFor(() => expect(playSound('select')).toBe(true))
    expect(getMotionConditions().gameRunning).toBe(false)
  })
})
