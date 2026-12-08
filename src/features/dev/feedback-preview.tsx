import { useEffect, useState, type ReactNode } from 'react'
import { BannerView } from '@/components/feedback/banner'
import { Button, UnavailableButton } from '@/components/feedback/button'
import { ConfirmDialog } from '@/components/feedback/confirm-dialog'
import { FormField } from '@/components/feedback/form-field'
import {
  ConflictChip,
  PlayConflictPrompt,
  SaveConflictDialog,
  type ConflictChoice,
} from '@/components/feedback/save-conflict'
import { ToastViewport } from '@/components/feedback/toast-viewport'
import { GameArt } from '@/components/library/game-art'
import { SaveStatus } from '@/components/library/save-status'
import { banners, type BannerInput } from '@/features/feedback/banners'
import { useBusyAction } from '@/features/feedback/busy'
import { useFormFields } from '@/features/feedback/fields'
import {
  createToastQueue,
  toasts,
  type ToastInput,
} from '@/features/feedback/toast-queue'
import {
  getMotionConditions,
  setMotionConditions,
} from '@/features/motion/motion'
import './feedback-preview.css'

/**
 * Design preview for Batch B (dev and test builds only). Compare with
 * docs/Design/reference/ui-reference/Feedback.html. The theme, size and motion switches here are
 * for this page only and are put back when you leave it.
 */

const sampleToasts: ToastInput[] = [
  {
    title: 'Backup complete',
    detail: 'Ashen Gate · 6 snapshots',
    tone: 'saves',
  },
  {
    title: '20 games hidden',
    detail: 'Moved out of All games',
    action: { label: 'Undo', run: () => {} },
  },
  {
    title: 'Added to Favorites',
    detail: 'Ashen Gate',
    action: { label: 'Undo', run: () => {} },
  },
]

const sampleBanners: BannerInput[] = [
  {
    id: 'offline',
    kind: 'offline',
    title: 'Offline',
    detail: 'Cloud is paused. Everything local still works.',
    actions: [{ label: 'Try again', run: () => {} }],
  },
  {
    id: 'quota',
    kind: 'quota',
    title: 'Uploads paused',
    detail: "You're at 4.9 of 5 GiB.",
    actions: [
      { label: 'Manage storage', run: () => {} },
      { label: 'See plans', run: () => {}, primary: true },
    ],
  },
  {
    id: 'source:steam',
    kind: 'problem',
    title: "Steam library couldn't be read.",
    detail: 'Other stores are fine.',
    actions: [
      { label: 'Details', run: () => {} },
      { label: 'Retry', run: () => {} },
    ],
  },
  {
    id: 'update',
    kind: 'update',
    title: 'Update ready',
    detail: "Restart when you're done playing.",
    actions: [
      { label: 'Later', run: () => {} },
      { label: 'Restart now', run: () => {}, primary: true },
    ],
  },
]

// Static examples never expire, so they can be compared at leisure.
const staticToasts = createToastQueue({ duration: 1e9, actionDuration: 1e9 })
sampleToasts.forEach((toast) => staticToasts.done(toast))
const staticTvToasts = createToastQueue({ duration: 1e9 })
staticTvToasts.done({
  title: 'Backup complete',
  detail: 'Ashen Gate',
  tone: 'saves',
})

const thisPc = {
  source: 'This PC',
  pcName: 'Living room PC',
  savedLabel: 'Saved today, 21:10',
  sizeLabel: '12.4 MB',
  uploadLabel: 'not uploaded yet',
}
const cloud = {
  source: 'Cloud',
  pcName: 'From Desk PC',
  savedLabel: 'Saved today, 20:55',
  sizeLabel: '12.1 MB',
  uploadLabel: 'uploaded 15 min ago',
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export function FeedbackPreview() {
  const [theme, setTheme] = useState<'obsidian' | 'aurora'>(() =>
    document.documentElement.dataset.theme === 'aurora' ? 'aurora' : 'obsidian',
  )
  const [tv, setTv] = useState(false)
  const [motionOff, setMotionOff] = useState(false)
  const size = tv ? 'tv' : 'desktop'

  // Page-only switches, restored on leave.
  useEffect(() => {
    const root = document.documentElement
    const previous = root.dataset.theme
    const motion = getMotionConditions()
    return () => {
      if (previous) root.dataset.theme = previous
      setMotionConditions({ performanceMode: motion.performanceMode })
    }
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])
  useEffect(() => {
    setMotionConditions({ performanceMode: motionOff })
  }, [motionOff])

  return (
    <div className="preview">
      <header className="preview__head">
        <div>
          <h1>Batch B · Feedback system</h1>
          <p>
            Design preview, not part of the app. Compare with Feedback.html.
          </p>
        </div>
        <div className="preview__switches">
          <Switch
            label="Theme"
            value={theme}
            options={[
              ['obsidian', 'Obsidian'],
              ['aurora', 'Aurora'],
            ]}
            onChange={setTheme}
          />
          <Switch
            label="Size"
            value={tv ? 'tv' : 'desktop'}
            options={[
              ['desktop', 'Desktop'],
              ['tv', 'TV'],
            ]}
            onChange={(value) => setTv(value === 'tv')}
          />
          <Switch
            label="Motion"
            value={motionOff ? 'off' : 'on'}
            options={[
              ['on', 'On'],
              ['off', 'Off'],
            ]}
            onChange={(value) => setMotionOff(value === 'off')}
          />
        </div>
      </header>

      <div className="preview__grid">
        <Block title="Toasts · bottom right, max 3">
          <ToastViewport queue={staticToasts} inline />
          <div className="preview__row">
            {sampleToasts.map((toast) => (
              <Button key={toast.title} onClick={() => toasts.done(toast)}>
                Show “{toast.title}”
              </Button>
            ))}
          </div>
          <GameHold />
          <Note>
            Live toasts appear in the corner. 5 s, or 10 s with Undo; hover or
            focus holds them; Esc dismisses.
          </Note>
        </Block>

        <Block title="Banners · under the title bar, persistent" wide>
          {sampleBanners.map((banner) => (
            <BannerView key={banner.id} banner={banner} />
          ))}
          <div className="preview__row">
            {sampleBanners.map((banner) => (
              <Button key={banner.id} onClick={() => banners.show(banner)}>
                Show {banner.kind}
              </Button>
            ))}
            <Button
              variant="ghost"
              onClick={() => sampleBanners.forEach((b) => banners.clear(b.id))}
            >
              Clear all
            </Button>
          </div>
          <Note>
            The live slot is under the title bar and shows one banner: problems
            › offline › uploads paused or near quota › update ready.
          </Note>
        </Block>

        <Block title="Buttons · busy and unavailable">
          <BusyButtons size={size} />
          <UnavailableButton
            reason="Available when you're back online."
            size={size}
          >
            Sync now
          </UnavailableButton>
        </Block>

        <Block title="Inline errors · forms">
          <FieldsDemo />
        </Block>

        <Block title="Confirm dialogs">
          <Dialogs size={size} />
        </Block>

        <Block title="Save conflict · Resolve (D34)" wide>
          <ConflictDemo size={size} />
        </Block>

        <Block title="Shadow Mode · same system, couch sized">
          <ToastViewport queue={staticTvToasts} inline tv />
          <Note>
            Switch Size to TV for couch-sized buttons and dialogs with key hints
            for the detected controller.
          </Note>
        </Block>

        <Block title="Library tiles · installing and other PC (5.4)" wide>
          <LibraryTilePreview />
          <Note>
            Built and styled, but no live data feeds them yet: stores do not
            report install progress to SHADOW HUB, and other PCs' libraries
            arrive with Cloud devices. Only the art is greyed.
          </Note>
        </Block>
      </div>
    </div>
  )
}

function Switch<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: [T, string][]
  onChange: (value: T) => void
}) {
  return (
    <fieldset className="preview__switch">
      <legend>{label}</legend>
      {options.map(([id, name]) => (
        <label key={id}>
          <input
            type="radio"
            name={label}
            checked={value === id}
            onChange={() => onChange(id)}
          />
          {name}
        </label>
      ))}
    </fieldset>
  )
}

function Block({
  title,
  wide = false,
  children,
}: {
  title: string
  wide?: boolean
  children: ReactNode
}) {
  return (
    <section
      className={
        wide ? 'preview__block preview__block--wide' : 'preview__block'
      }
    >
      <h2>{title}</h2>
      {children}
    </section>
  )
}

function Note({ children }: { children: ReactNode }) {
  return <p className="preview__note">{children}</p>
}

function GameHold() {
  const [playing, setPlaying] = useState(false)
  return (
    <div className="preview__row">
      <Button
        onClick={() => {
          if (playing) toasts.resume()
          else toasts.pause()
          setPlaying(!playing)
        }}
      >
        {playing ? 'End game (show summary)' : 'Start game (hold toasts)'}
      </Button>
    </div>
  )
}

function BusyButtons({ size }: { size: 'desktop' | 'tv' }) {
  const backUp = useBusyAction(() => wait(2500))
  return (
    <>
      <div className="preview__row">
        <Button
          variant="primary"
          size={size}
          busy={backUp.busy}
          busyLabel="Backing up…"
          onClick={() => void backUp.run()}
        >
          Back up now
        </Button>
        <Button variant="primary" size={size} busy busyLabel="Backing up…">
          Back up now
        </Button>
      </div>
      <div className="preview__row">
        <Button size={size} busy busyLabel="Checking…">
          Keep both versions
        </Button>
        <Button size={size}>Keep both versions</Button>
      </div>
    </>
  )
}

function FieldsDemo() {
  const { field, validateAll } = useFormFields({
    email: {
      validate: (value) =>
        /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value.trim())
          ? null
          : 'That email looks incomplete. Check the part after the @.',
    },
    pcName: {
      initial: 'Living room PC',
      validate: (value) => (value.trim() ? null : 'Give this PC a name.'),
    },
  })
  const [saved, setSaved] = useState(false)
  return (
    <form
      className="preview__form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        setSaved(validateAll())
      }}
    >
      <FormField label="Email" type="email" field={field('email')} />
      <FormField
        label="PC name"
        field={field('pcName')}
        saved={saved ? 'Saved' : undefined}
      />
      <div>
        <Button type="submit" variant="primary">
          Save
        </Button>
      </div>
    </form>
  )
}

function Dialogs({ size }: { size: 'desktop' | 'tv' }) {
  const [open, setOpen] = useState<'restore' | 'delete' | null>(null)
  const close = () => setOpen(null)
  return (
    <>
      <div className="preview__row">
        <Button size={size} onClick={() => setOpen('restore')}>
          Restore save…
        </Button>
        <Button size={size} onClick={() => setOpen('delete')}>
          Delete snapshots…
        </Button>
      </div>
      <ConfirmDialog
        open={open === 'restore'}
        size={size}
        title="Restore save from 2 h ago?"
        description="Ashen Gate. Your current save is kept as a safety snapshot, so you can undo this."
        confirmLabel="Restore"
        onConfirm={close}
        onCancel={close}
      />
      <ConfirmDialog
        open={open === 'delete'}
        size={size}
        tone="danger"
        title="Delete 6 snapshots?"
        description="Ashen Gate. This can't be undone. Your current save stays."
        confirmLabel="Delete snapshots"
        onConfirm={close}
        onCancel={close}
      />
      <Note>
        Focus starts on Cancel. The action button says the action. Esc / B
        cancels.
      </Note>
    </>
  )
}

function ConflictDemo({ size }: { size: 'desktop' | 'tv' }) {
  const [open, setOpen] = useState<'conflict' | 'play' | null>(null)
  const [busyChoice, setBusyChoice] = useState<ConflictChoice | null>(null)
  const [blocked, setBlocked] = useState(false)
  return (
    <>
      <div className="preview__row">
        <Button size={size} onClick={() => setOpen('conflict')}>
          Open conflict dialog
        </Button>
        <Button
          size={size}
          onClick={() => {
            setBlocked(true)
            setOpen('conflict')
            void wait(2000).then(() => setBlocked(false))
          }}
        >
          Open while a sync settles
        </Button>
        <Button size={size} onClick={() => setOpen('play')}>
          Play (with conflict)…
        </Button>
      </div>
      <div className="preview__row">
        <ConflictChip onResolve={() => setOpen('conflict')} />
        <span className="preview__why">
          Shown on the tile, the detail pane and the Saves card until resolved.
        </span>
      </div>
      <SaveConflictDialog
        open={open === 'conflict'}
        size={size}
        gameTitle="Ashen Gate"
        thisPc={thisPc}
        cloud={cloud}
        blocked={blocked}
        busyChoice={busyChoice}
        onDecideLater={() => setOpen(null)}
        onChoose={(choice) => {
          setBusyChoice(choice)
          void wait(1500).then(() => {
            setBusyChoice(null)
            setOpen(null)
          })
        }}
      />
      <PlayConflictPrompt
        open={open === 'play'}
        size={size}
        gameTitle="Ashen Gate"
        onResolveFirst={() => setOpen('conflict')}
        onPlay={() => setOpen(null)}
        onCancel={() => setOpen(null)}
      />
    </>
  )
}

function PreviewTile({
  title,
  greyed = false,
  progress,
  caption,
}: {
  title: string
  greyed?: boolean
  progress?: number
  caption: ReactNode
}) {
  return (
    <div className="sh-tile preview__tile">
      <GameArt title={title} greyed={greyed} progress={progress} />
      <div className="sh-tile__title" title={title}>
        {title}
      </div>
      {caption}
    </div>
  )
}

function LibraryTilePreview() {
  return (
    <>
      <div className="preview__tiles">
        <PreviewTile
          title="Neon Harbor"
          greyed
          progress={42}
          caption={
            <span className="sh-caption sh-caption--now">Installing · 42%</span>
          }
        />
        <PreviewTile
          title="Ash & Ember"
          greyed
          caption={
            <span className="sh-caption sh-caption--now">
              Installing in GOG…
            </span>
          }
        />
        <PreviewTile
          title="Pale Signal"
          greyed
          caption={
            <span className="sh-caption">
              <span className="sh-save-status__dot preview__dot-off" />
              On Desk PC
            </span>
          }
        />
        <PreviewTile
          title="Iron Orchard"
          caption={
            <span className="sh-caption sh-caption--now">
              <span className="sh-save-status__dot" />
              Ready to play
            </span>
          }
        />
        <PreviewTile
          title="Star Drift"
          caption={
            <SaveStatus className="sh-caption" status="cloud" store="Steam" />
          }
        />
      </div>
      <div className="sh-state-pane preview__install">
        <div>
          <strong>Installing in Steam · 42%</strong>
          <p className="sh-why">6.1 of 14.5 GB · about 8 min left</p>
        </div>
        <Button variant="ghost">Open Steam ↗</Button>
      </div>
    </>
  )
}
