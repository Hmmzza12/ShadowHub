import { SquareArt } from '@/features/artwork/square-art'
import { useRef, useState, type CSSProperties } from 'react'
import { Button } from '@/components/feedback/button'
import { requestCouchMode } from '@/features/couch/navigation'
import { CachedArtwork } from '@/features/library/cached-artwork'
import {
  PickGroup,
  SettingRow,
  SettingsSection,
} from '@/features/settings/settings-controls'
import { hoursText } from '@/lib/stats-ipc'
import { cn } from '@/lib/utils'
import {
  AVATAR_COLORS,
  AVATAR_COLOR_NAMES,
  BIO_LIMIT,
  NAME_LIMIT,
  byHandSuffix,
  profileIpc,
  type ProfileShowcaseGame,
  type ProfileView,
} from '@/lib/profile-ipc'
import { GamePicker } from './game-picker'
import { ProfileAvatar, ProfileBanner } from './profile-avatar'
import { ProfileNumbers } from './profile-numbers'
import { ProfileRatings } from './profile-ratings'
import { RarestAchievements } from './rarest-achievements'
import { useKeepProfile, useProfile } from './use-profile'
import './profile.css'

type Picking =
  | { for: 'avatar-icon' }
  | { for: 'avatar-cover' }
  | { for: 'banner' }
  | { for: 'showcase'; slot: number }
  | null

function explain(cause: unknown) {
  return typeof cause === 'string' && cause
    ? cause
    : 'That could not be saved. Nothing was changed.'
}

/**
 * Settings › Profile: the person's name, bio, round picture, banner, up to three pinned games, what they
 * beat and rated, their numbers and their rarest achievements. Local to this PC and free; nothing here needs an account.
 */
export function ProfilePage() {
  const profile = useProfile()
  const keep = useKeepProfile()
  const [picking, setPicking] = useState<Picking>(null)
  const [message, setMessage] = useState<string | null>(null)
  const view = profile.data
  const run = (work: Promise<ProfileView | null>) => {
    setMessage(null)
    work.then(keep).catch((cause: unknown) => setMessage(explain(cause)))
  }
  if (!view)
    return (
      <section className="sh-profile-page" aria-label="Profile">
        <p role="status" aria-busy={profile.isPending || undefined}>
          {profile.isError ? 'Your profile could not be read.' : 'Loading…'}
        </p>
      </section>
    )
  const color = view.avatar.color
  const showcaseIds = view.showcase.map((game) => game.gameId)
  const pick = (gameId: string) => {
    const current = picking
    setPicking(null)
    if (!current) return
    if (current.for === 'avatar-icon')
      run(profileIpc.setAvatar('game_icon', gameId, color))
    else if (current.for === 'avatar-cover')
      run(profileIpc.setAvatar('game_cover', gameId, color))
    else if (current.for === 'banner') run(profileIpc.setBanner('game', gameId))
    else {
      const next = [...showcaseIds]
      next[current.slot] = gameId
      run(profileIpc.setShowcase(next.filter(Boolean)))
    }
  }
  const pickTitle =
    picking?.for === 'banner'
      ? 'Choose a game for your banner'
      : picking?.for === 'showcase'
        ? 'Choose a game to show'
        : picking?.for === 'avatar-icon'
          ? 'Choose a game for your icon'
          : 'Choose a game for your cover picture'
  return (
    <section className="sh-profile-page" aria-label="Profile">
      <div className="sh-profile-page__hero">
        <ProfileBanner profile={view} />
        <Button
          className="sh-profile-page__tv"
          onClick={() => requestCouchMode(true, '/tv/profile')}
        >
          Preview in Shadow Mode
        </Button>
        <div className="sh-profile-page__who">
          <ProfileAvatar profile={view} />
          <div>
            <h2 className="sh-profile-page__name">{view.name ?? 'This PC'}</h2>
            {view.bio ? (
              <span className="sh-profile-page__bio">{view.bio}</span>
            ) : (
              <span className="sh-profile-page__sub">
                Only on this PC. Never uploaded, never public.
              </span>
            )}
          </div>
        </div>
      </div>

      <AboutYou view={view} run={run} />

      <SettingsSection title="Picture and banner">
        <SettingRow
          title="Picture"
          description="A colour with your initial, an image, or a game’s icon or cover."
        >
          <div className="sh-swatches" role="group" aria-label="Colour">
            {AVATAR_COLORS.map((name) => (
              <button
                key={name}
                type="button"
                className={`sh-swatch sh-avatar sh-avatar--${name}`}
                style={{ '--avatar-size': '24px' } as CSSProperties}
                aria-label={AVATAR_COLOR_NAMES[name]}
                title={AVATAR_COLOR_NAMES[name]}
                aria-pressed={color === name}
                onClick={() =>
                  run(
                    profileIpc.setAvatar(
                      view.avatar.kind,
                      view.avatar.gameId,
                      name,
                    ),
                  )
                }
              />
            ))}
          </div>
          <PickGroup
            label="Picture from"
            value={view.avatar.kind}
            options={[
              ['initials', 'Initial'],
              ['image', 'Image…'],
              ['game_icon', 'Game icon…'],
              ['game_cover', 'Game cover…'],
            ]}
            onPick={(kind) => {
              if (kind === 'initials')
                run(profileIpc.setAvatar('initials', null, color))
              else if (kind === 'image') run(profileIpc.chooseImage('avatar'))
              else
                setPicking({
                  for: kind === 'game_icon' ? 'avatar-icon' : 'avatar-cover',
                })
            }}
          />
        </SettingRow>
        <SettingRow
          title="Banner"
          description="Behind your name on the profile and in Shadow Mode."
        >
          <PickGroup
            label="Banner from"
            value={view.banner.kind}
            options={[
              ['none', 'None'],
              ['game', 'Game background…'],
              ['image', 'Image…'],
            ]}
            onPick={(kind) => {
              if (kind === 'none') run(profileIpc.setBanner('none', null))
              else if (kind === 'image') run(profileIpc.chooseImage('banner'))
              else setPicking({ for: 'banner' })
            }}
          />
        </SettingRow>
      </SettingsSection>

      <Showcase
        games={view.showcase}
        onOrder={(ids) => run(profileIpc.setShowcase(ids))}
        onPick={(slot) => setPicking({ for: 'showcase', slot })}
      />

      <ProfileRatings hoursMs={view.stats.hoursMs} />

      <SettingsSection title="Your numbers" plain>
        <ProfileNumbers stats={view.stats} />
        <p className="sh-set-note">
          Hours include what Steam recorded for your games.
        </p>
      </SettingsSection>

      {view.rarest.length > 0 ? (
        <SettingsSection title="Rarest achievements" plain>
          <RarestAchievements items={view.rarest} detailed />
        </SettingsSection>
      ) : null}

      <div className="sh-set-actions">
        <Button variant="ghost" onClick={() => run(profileIpc.reset())}>
          Reset profile
        </Button>
      </div>
      {message ? (
        <p role="alert" className="sh-set-error">
          {message}
        </p>
      ) : null}

      <GamePicker
        open={picking !== null}
        title={pickTitle}
        grid={picking?.for === 'avatar-icon' || picking?.for === 'avatar-cover'}
        skip={picking?.for === 'showcase' ? showcaseIds : []}
        onPick={pick}
        onCancel={() => setPicking(null)}
      />
    </section>
  )
}

/** Name and bio in one form: Save keeps both, Undo goes back to what is saved. */
function AboutYou({
  view,
  run,
}: {
  view: ProfileView
  run: (work: Promise<ProfileView | null>) => void
}) {
  // null while the field shows what is saved.
  const [name, setName] = useState<string | null>(null)
  const [bio, setBio] = useState<string | null>(null)
  const nameText = name ?? view.name ?? ''
  const bioText = bio ?? view.bio ?? ''
  const nameChanged = nameText.trim() !== (view.name ?? '')
  const bioChanged = bioText.trim() !== (view.bio ?? '')
  const changed = nameChanged || bioChanged
  const undo = () => {
    setName(null)
    setBio(null)
  }
  const save = async () => {
    let next: ProfileView | null = null
    if (nameChanged) next = await profileIpc.setName(nameText.trim() || null)
    if (bioChanged) next = await profileIpc.setBio(bioText.trim() || null)
    undo()
    return next
  }
  return (
    <SettingsSection title="About you">
      <form
        className="sh-profile-about"
        onSubmit={(event) => {
          event.preventDefault()
          if (changed) run(save())
        }}
      >
        <div className="sh-field">
          <label htmlFor="profile-name">Name</label>
          <input
            id="profile-name"
            className="sh-input"
            value={nameText}
            placeholder="This PC"
            autoComplete="off"
            aria-describedby="profile-name-note"
            onChange={(event) => setName(limit(event.target.value, NAME_LIMIT))}
          />
          <span id="profile-name-note" className="sh-set-note">
            {count(nameText)} of {NAME_LIMIT}. Shown in the sidebar, in Shadow
            Mode and in your year in review.
          </span>
        </div>
        <div className="sh-field">
          <label htmlFor="profile-bio">Bio</label>
          <input
            id="profile-bio"
            className="sh-input"
            value={bioText}
            placeholder="One line about you"
            autoComplete="off"
            aria-describedby="profile-bio-note"
            onChange={(event) =>
              setBio(limit(event.target.value.replace(/\s+/g, ' '), BIO_LIMIT))
            }
          />
          <span id="profile-bio-note" className="sh-set-note">
            {count(bioText)} of {BIO_LIMIT}. One line under your name.
          </span>
        </div>
        <div className="sh-profile-about__foot">
          <Button variant="ghost" disabled={!changed} onClick={undo}>
            Undo
          </Button>
          <Button type="submit" variant="primary" disabled={!changed}>
            Save
          </Button>
        </div>
      </form>
    </SettingsSection>
  )
}

const limit = (text: string, most: number) =>
  Array.from(text).slice(0, most).join('')
const count = (text: string) => Array.from(text.trim()).length

/** Up to three pinned games. A card is dragged onto another place, or moved with its arrow buttons. */
function Showcase({
  games,
  onOrder,
  onPick,
}: {
  games: ProfileShowcaseGame[]
  onOrder: (ids: string[]) => void
  onPick: (slot: number) => void
}) {
  const list = useRef<HTMLUListElement>(null)
  const [drag, setDrag] = useState<{
    from: number
    startX: number
    x: number
    over: number
  } | null>(null)
  const ids = games.map((game) => game.gameId)
  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= ids.length) return
    const next = [...ids]
    next.splice(to, 0, ...next.splice(from, 1))
    onOrder(next)
  }
  /** The place under the pointer. The dragged card moves with it, so its own box is left out. */
  const placeOther = (x: number, own: number) => {
    const cards = [...(list.current?.children ?? [])].slice(0, ids.length)
    const at = cards.findIndex((card, index) => {
      if (index === own) return false
      const box = card.getBoundingClientRect()
      return x >= box.left && x <= box.right
    })
    return at === -1 ? own : at
  }
  return (
    <SettingsSection title="Showcase">
      <div className="sh-profile-showcase">
        <p className="sh-set-note">
          Up to three games, shown on your profile and in Shadow Mode. Drag a
          cover to reorder.
        </p>
        <ul className="sh-showcase" aria-label="Showcase" ref={list}>
          {[0, 1, 2].map((slot) => {
            const game = games[slot]
            const dragged = drag?.from === slot
            return (
              <li
                key={game?.gameId ?? `empty-${slot}`}
                className={cn(
                  'sh-showcase__card',
                  dragged && 'sh-showcase__card--dragged',
                  drag !== null &&
                    !dragged &&
                    drag.over === slot &&
                    'sh-showcase__card--over',
                )}
                style={
                  dragged
                    ? { transform: `translateX(${drag.x - drag.startX}px)` }
                    : undefined
                }
              >
                {game ? (
                  <>
                    <span
                      className={cn(
                        'sh-showcase__cover',
                        ids.length > 1 && 'sh-showcase__cover--grab',
                      )}
                      aria-hidden="true"
                      onPointerDown={(event) => {
                        if (event.button !== 0 || ids.length < 2) return
                        event.currentTarget.setPointerCapture(event.pointerId)
                        setDrag({
                          from: slot,
                          startX: event.clientX,
                          x: event.clientX,
                          over: slot,
                        })
                      }}
                      onPointerMove={(event) => {
                        if (!dragged) return
                        setDrag({
                          ...drag,
                          x: event.clientX,
                          over: placeOther(event.clientX, slot),
                        })
                      }}
                      onPointerUp={() => {
                        if (!dragged) return
                        setDrag(null)
                        if (drag.over >= 0) move(slot, drag.over)
                      }}
                      onPointerCancel={() => setDrag(null)}
                    >
                      <SquareArt
                        gameId={game.gameId}
                        className="sh-showcase__square"
                        fallback={
                          game.coverId ? (
                            <CachedArtwork
                              id={game.coverId}
                              alt=""
                              fallback={null}
                            />
                          ) : null
                        }
                      />
                    </span>
                    <span className="sh-showcase__title" title={game.title}>
                      {game.title}
                    </span>
                    <span className="sh-showcase__meta">
                      {hoursText(game.playedMs)}
                      {game.achievementTotal > 0
                        ? ` · ${game.achievementUnlocked} of ${game.achievementTotal} achievements${byHandSuffix(game.achievementSource)}`
                        : ''}
                    </span>
                    <span className="sh-showcase__actions">
                      <Button
                        aria-label={`Change game ${slot + 1}`}
                        onClick={() => onPick(slot)}
                      >
                        Change
                      </Button>
                      <Button
                        variant="ghost"
                        aria-label={`Remove ${game.title} from the showcase`}
                        onClick={() =>
                          onOrder(ids.filter((_, at) => at !== slot))
                        }
                      >
                        Remove
                      </Button>
                      {ids.length > 1 ? (
                        <span className="sh-showcase__move">
                          <button
                            type="button"
                            aria-label={`Move ${game.title} earlier`}
                            disabled={slot === 0}
                            onClick={() => move(slot, slot - 1)}
                          >
                            ‹
                          </button>
                          <button
                            type="button"
                            aria-label={`Move ${game.title} later`}
                            disabled={slot === ids.length - 1}
                            onClick={() => move(slot, slot + 1)}
                          >
                            ›
                          </button>
                        </span>
                      ) : null}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="sh-showcase__empty">Empty</span>
                    <span className="sh-showcase__actions">
                      <Button
                        aria-label={`Add game ${slot + 1}`}
                        onClick={() => onPick(Math.min(slot, ids.length))}
                      >
                        Add a game…
                      </Button>
                    </span>
                  </>
                )}
              </li>
            )
          })}
        </ul>
      </div>
    </SettingsSection>
  )
}
