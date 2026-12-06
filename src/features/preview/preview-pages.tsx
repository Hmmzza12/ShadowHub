import { useState, type ReactNode } from 'react'
import './preview.css'

/** The marker on every screen that is not finished: what shows is sample content, not your data. */
export function PreviewBadge({
  children = 'Preview',
}: {
  children?: ReactNode
}) {
  return <span className="sh-preview__badge">{children}</span>
}

function PreviewNote({ children }: { children: ReactNode }) {
  return (
    <p className="sh-preview__note" role="note">
      <PreviewBadge />
      <span>{children}</span>
    </p>
  )
}

const SAMPLE_GAMES = [
  {
    title: 'Ashen Gate',
    why: 'You stopped 3 hours before the end. About 3 h to finish.',
    tint: '#b4552a',
  },
  {
    title: 'Neon Harbor',
    why: 'Short sessions fit tonight: 40 minutes a run.',
    tint: '#a02f8c',
  },
  {
    title: 'Iron Orchard',
    why: 'Installed, and you have not played it in a month.',
    tint: '#4a7a3a',
  },
]

/** C1 · What should I play tonight? Three picks with the reason for each (sample content). */
export function WhatToPlay() {
  const [time, setTime] = useState('Any time')
  const [mood, setMood] = useState('Any mood')
  const [installed, setInstalled] = useState(true)
  const [skipped, setSkipped] = useState<string[]>([])
  const picks = SAMPLE_GAMES.filter((game) => !skipped.includes(game.title))
  return (
    <section className="sh-preview" aria-labelledby="play-title">
      <header className="sh-preview__head">
        <h1 id="play-title">What should I play tonight?</h1>
        <PreviewBadge />
      </header>
      <PreviewNote>
        Sample picks. When this is finished it chooses from your own library and
        says why.
      </PreviewNote>
      <div className="sh-preview__filters" role="group" aria-label="Filters">
        {['Any time', '30 min', '1–2 h', 'Long'].map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={time === value}
            onClick={() => setTime(value)}
          >
            {value}
          </button>
        ))}
        {['Any mood', 'Chill', 'Intense', 'Story'].map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={mood === value}
            onClick={() => setMood(value)}
          >
            {value}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={installed}
          onClick={() => setInstalled((value) => !value)}
        >
          Installed only
        </button>
      </div>
      <ul className="sh-preview__picks" aria-label="Sample picks">
        {picks.map((game) => (
          <li key={game.title} className="sh-preview__pick">
            <span
              className="sh-preview__art"
              style={{ background: game.tint }}
              aria-hidden="true"
            >
              {game.title.slice(0, 2).toUpperCase()}
            </span>
            <span className="sh-preview__pickbody">
              <b>{game.title}</b>
              <span>{game.why}</span>
            </span>
            <button
              type="button"
              className="sh-preview__ghost"
              onClick={() => setSkipped((list) => [...list, game.title])}
            >
              Not this one
            </button>
          </li>
        ))}
        {picks.length === 0 ? (
          <li className="sh-preview__empty">
            That was all three sample picks.{' '}
            <button
              type="button"
              className="sh-preview__ghost"
              onClick={() => setSkipped([])}
            >
              Shuffle
            </button>
          </li>
        ) : null}
      </ul>
    </section>
  )
}

/** C4 · New smart collection: rules with all / any and a live count (sample). */
export function SmartCollections() {
  const [mode, setMode] = useState<'all' | 'any'>('all')
  const [rules, setRules] = useState([
    ['Status', 'is', 'Backlog'],
    ['Time to beat', 'is less than', '10 hours'],
    ['Installed', 'is', 'Yes'],
  ])
  const count = Math.max(0, 14 - rules.length * 3 + (mode === 'any' ? 8 : 0))
  return (
    <section className="sh-preview" aria-labelledby="smart-title">
      <header className="sh-preview__head">
        <h1 id="smart-title">New smart collection</h1>
        <PreviewBadge />
      </header>
      <PreviewNote>
        This shows how rules will work. The count is sample data, and nothing is
        saved yet.
      </PreviewNote>
      <label className="sh-preview__field">
        Name
        <input defaultValue="Short and waiting" aria-label="Name" />
      </label>
      <p className="sh-preview__rulehead">
        Games that match
        <span className="sh-preview__seg" role="group" aria-label="Match">
          {(['all', 'any'] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              onClick={() => setMode(value)}
            >
              {value}
            </button>
          ))}
        </span>
        of these rules:
      </p>
      <ul className="sh-preview__rules" aria-label="Rules">
        {rules.map((rule, index) => (
          <li key={rule.join('-')}>
            {rule.map((part) => (
              <span key={part}>{part}</span>
            ))}
            <button
              type="button"
              aria-label={`Remove rule ${rule[0]}`}
              onClick={() =>
                setRules((list) => list.filter((_, at) => at !== index))
              }
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="sh-preview__ghost"
        onClick={() => setRules((list) => [...list, ['Favorite', 'is', 'Yes']])}
      >
        + Add a rule
      </button>
      <p className="sh-preview__count" role="status">
        {count} {count === 1 ? 'game matches' : 'games match'} (sample)
      </p>
      <div className="sh-preview__actions">
        <button type="button" className="sh-preview__ghost" disabled>
          Create collection
        </button>
        <span>Not available in the preview.</span>
      </div>
    </section>
  )
}

/** C6 · Save Guard and Discord status (sample). */
export function SaveGuardDiscord() {
  const [guard, setGuard] = useState(true)
  const [discord, setDiscord] = useState(true)
  return (
    <section className="sh-preview" aria-label="Save Guard and Discord">
      <PreviewNote>
        Neither works yet. Switches here only show how they will look.
      </PreviewNote>
      <div className="sh-preview__card">
        <div className="sh-preview__row">
          <span>
            <b>Save Guard</b>
            <span>
              A safety copy of your saves at every Play, before the game starts.
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={guard}
            aria-label="Save Guard"
            className="sh-preview__switch"
            onClick={() => setGuard((value) => !value)}
          />
        </div>
        <p className="sh-preview__fine">
          {guard
            ? 'Sample: the last safety copy was made 12 minutes ago, before Ashen Gate.'
            : 'Off: no copy is made at Play.'}
        </p>
      </div>
      <div className="sh-preview__card">
        <div className="sh-preview__row">
          <span>
            <b>Discord status</b>
            <span>Show what you are playing on your Discord profile.</span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={discord}
            aria-label="Discord status"
            className="sh-preview__switch"
            onClick={() => setDiscord((value) => !value)}
          />
        </div>
        {discord ? (
          <div
            className="sh-preview__discord"
            aria-label="What friends would see (sample)"
          >
            <b>Playing Ashen Gate</b>
            <span>on SHADOW HUB · 1 h 12 min</span>
          </div>
        ) : null}
      </div>
    </section>
  )
}

/** D · Profile page: banner, avatar, bio, favourites, rarest achievements and stats (sample). */
export function ProfilePreview() {
  return (
    <section className="sh-preview" aria-label="Profile">
      <PreviewNote>
        A sample profile. It will be private: yours, synced with Cloud, never
        public.
      </PreviewNote>
      <div className="sh-preview__banner" aria-hidden="true" />
      <div className="sh-preview__who">
        <span className="sh-preview__avatar" aria-hidden="true">
          S
        </span>
        <span>
          <b>Shadow</b>
          <span>Plays slowly, finishes rarely. Backlog of 211 games.</span>
        </span>
      </div>
      <div className="sh-preview__grid">
        <div className="sh-preview__card">
          <h3 className="sh-preview__label">Favourite games</h3>
          <p>Ashen Gate · Neon Harbor · Star Drift</p>
        </div>
        <div className="sh-preview__card">
          <h3 className="sh-preview__label">Rarest achievements</h3>
          <p>Ashbearer · 1.8% of players</p>
        </div>
        <div className="sh-preview__card">
          <h3 className="sh-preview__label">This year</h3>
          <p>412 h across 38 games</p>
        </div>
      </div>
    </section>
  )
}

/** I + J · Will it run, and More from this series: two cards for a game's Overview (sample). */
export function GameInsightsPreview() {
  return (
    <section
      className="sh-preview sh-preview--inline"
      aria-label="Will it run and series (sample)"
    >
      <div className="sh-preview__card">
        <div className="sh-preview__cardhead">
          <h3 className="sh-preview__label">Will it run?</h3>
          <PreviewBadge />
        </div>
        <ul className="sh-preview__checks">
          <li>
            Memory: 16 GB of 8 GB needed <b>Meets</b>
          </li>
          <li>
            Space: 60 GB needed, 214 GB free <b>Meets</b>
          </li>
          <li>
            Windows 11 <b>Meets</b>
          </li>
          <li>
            Graphics card <b>Meets minimum</b> <i>Estimate</i>
          </li>
        </ul>
      </div>
      <div className="sh-preview__card">
        <div className="sh-preview__cardhead">
          <h3 className="sh-preview__label">More from this series</h3>
          <PreviewBadge />
        </div>
        <p>
          Sample titles: Ashen Gate II · Ashen Gate: Embers · Ashen Gate
          Remastered
        </p>
      </div>
    </section>
  )
}
