import { SquareArt } from '@/features/artwork/square-art'
import { useState, type CSSProperties } from 'react'
import { Button } from '@/components/feedback/button'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { hoursText } from '@/lib/stats-ipc'
import {
  AVATAR_COLORS,
  AVATAR_COLOR_NAMES,
  BIO_LIMIT,
  NAME_LIMIT,
  byHandSuffix,
  profileIpc,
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
 * Settings › Profile (D, round 2): the person's name, round picture, banner, up to three pinned games and
 * the numbers that already exist. Local to this PC and free; nothing here needs an account.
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

      <NameSection key={view.name ?? ''} view={view} run={run} />
      <BioSection key={`bio-${view.bio ?? ''}`} view={view} run={run} />

      <div className="sh-profile-section">
        <h2>Picture</h2>
        <div className="sh-profile-row">
          <div className="sh-swatches" role="group" aria-label="Colour">
            {AVATAR_COLORS.map((name) => (
              <button
                key={name}
                type="button"
                className={`sh-swatch sh-avatar sh-avatar--${name}`}
                style={{ '--avatar-size': '28px' } as CSSProperties}
                aria-label={AVATAR_COLOR_NAMES[name]}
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
        </div>
        <div className="sh-choice" role="group" aria-label="Picture from">
          <Button
            aria-pressed={view.avatar.kind === 'initials'}
            onClick={() => run(profileIpc.setAvatar('initials', null, color))}
          >
            Your initial
          </Button>
          <Button
            aria-pressed={view.avatar.kind === 'image'}
            onClick={() => run(profileIpc.chooseImage('avatar'))}
          >
            Image file…
          </Button>
          <Button
            aria-pressed={view.avatar.kind === 'game_icon'}
            onClick={() => setPicking({ for: 'avatar-icon' })}
          >
            A game’s icon…
          </Button>
          <Button
            aria-pressed={view.avatar.kind === 'game_cover'}
            onClick={() => setPicking({ for: 'avatar-cover' })}
          >
            A game’s cover…
          </Button>
        </div>
      </div>

      <div className="sh-profile-section">
        <h2>Banner</h2>
        <div className="sh-choice" role="group" aria-label="Banner from">
          <Button
            aria-pressed={view.banner.kind === 'none'}
            onClick={() => run(profileIpc.setBanner('none', null))}
          >
            None
          </Button>
          <Button
            aria-pressed={view.banner.kind === 'game'}
            onClick={() => setPicking({ for: 'banner' })}
          >
            A game’s background…
          </Button>
          <Button
            aria-pressed={view.banner.kind === 'image'}
            onClick={() => run(profileIpc.chooseImage('banner'))}
          >
            Image file…
          </Button>
        </div>
      </div>

      <div className="sh-profile-section">
        <h2>Showcase</h2>
        <p className="sh-profile-count">Up to three games you want to show.</p>
        <ul className="sh-showcase" aria-label="Showcase">
          {[0, 1, 2].map((slot) => {
            const game = view.showcase[slot]
            return (
              <li key={slot} className="sh-showcase__card">
                {game ? (
                  <>
                    <span className="sh-showcase__cover" aria-hidden="true">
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
                    <span className="sh-showcase__title">{game.title}</span>
                    <span className="sh-showcase__meta">
                      {hoursText(game.playedMs)}
                      {game.achievementTotal > 0
                        ? ` · ${game.achievementUnlocked} of ${game.achievementTotal} achievements${byHandSuffix(game.achievementSource)}`
                        : ''}
                    </span>
                    <span className="sh-showcase__actions">
                      <Button
                        aria-label={`Change game ${slot + 1}`}
                        onClick={() => setPicking({ for: 'showcase', slot })}
                      >
                        Change
                      </Button>
                      <Button
                        variant="ghost"
                        aria-label={`Remove ${game.title} from the showcase`}
                        onClick={() =>
                          run(
                            profileIpc.setShowcase(
                              showcaseIds.filter((_, at) => at !== slot),
                            ),
                          )
                        }
                      >
                        Remove
                      </Button>
                    </span>
                  </>
                ) : (
                  <>
                    <span className="sh-showcase__empty">Empty</span>
                    <Button
                      aria-label={`Add game ${slot + 1}`}
                      onClick={() =>
                        setPicking({
                          for: 'showcase',
                          slot: Math.min(slot, showcaseIds.length),
                        })
                      }
                    >
                      Add a game…
                    </Button>
                  </>
                )}
              </li>
            )
          })}
        </ul>
      </div>

      <ProfileRatings hoursMs={view.stats.hoursMs} />

      <div className="sh-profile-section">
        <h2>Your numbers</h2>
        <ProfileNumbers stats={view.stats} />
        <p className="sh-profile-count">
          Hours include what Steam recorded for your games.
        </p>
      </div>

      {view.rarest.length > 0 ? (
        <div className="sh-profile-section">
          <h2>Rarest achievements</h2>
          <RarestAchievements items={view.rarest} />
        </div>
      ) : null}

      <div className="sh-after-beta" role="note">
        <b>After the beta</b>
        <span>
          Friends, online status, keeping your profile in sync between PCs and
          sharing it. None of them is needed here: your profile works fully on
          this PC.
        </span>
      </div>

      <div className="sh-profile-row">
        <Button variant="ghost" onClick={() => run(profileIpc.reset())}>
          Reset profile
        </Button>
      </div>
      {message ? (
        <p role="alert" className="sh-profile-count">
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

function NameSection({
  view,
  run,
}: {
  view: ProfileView
  run: (work: Promise<ProfileView | null>) => void
}) {
  const [text, setText] = useState(view.name ?? '')
  const length = Array.from(text.trim()).length
  const changed = text.trim() !== (view.name ?? '')
  const invalid = length > NAME_LIMIT
  return (
    <form
      className="sh-profile-section"
      onSubmit={(event) => {
        event.preventDefault()
        if (changed && !invalid)
          run(profileIpc.setName(length === 0 ? null : text.trim()))
      }}
    >
      <h2>
        <label htmlFor="profile-name">Name</label>
      </h2>
      <div className="sh-profile-name">
        <input
          id="profile-name"
          className="sh-input"
          value={text}
          placeholder="This PC"
          autoComplete="off"
          aria-invalid={invalid || undefined}
          aria-describedby="profile-name-note"
          onChange={(event) =>
            setText(
              Array.from(event.target.value).slice(0, NAME_LIMIT).join(''),
            )
          }
        />
        <Button
          type="submit"
          variant="primary"
          aria-disabled={!changed || undefined}
        >
          Save name
        </Button>
      </div>
      <span id="profile-name-note" className="sh-profile-count">
        {length} of {NAME_LIMIT} characters. It shows in the sidebar, on the TV
        and in your year in review. Leave it empty to go back to “This PC”.
      </span>
    </form>
  )
}

function BioSection({
  view,
  run,
}: {
  view: ProfileView
  run: (work: Promise<ProfileView | null>) => void
}) {
  const [text, setText] = useState(view.bio ?? '')
  const length = Array.from(text.trim()).length
  const changed = text.trim() !== (view.bio ?? '')
  return (
    <form
      className="sh-profile-section"
      onSubmit={(event) => {
        event.preventDefault()
        if (changed && length <= BIO_LIMIT)
          run(profileIpc.setBio(length === 0 ? null : text.trim()))
      }}
    >
      <h2>
        <label htmlFor="profile-bio">Bio</label>
      </h2>
      <div className="sh-profile-name">
        <input
          id="profile-bio"
          className="sh-input sh-input--wide"
          value={text}
          placeholder="One line about you"
          autoComplete="off"
          aria-describedby="profile-bio-note"
          onChange={(event) =>
            setText(
              Array.from(event.target.value.replace(/\s+/g, ' '))
                .slice(0, BIO_LIMIT)
                .join(''),
            )
          }
        />
        <Button
          type="submit"
          variant="primary"
          aria-disabled={!changed || undefined}
        >
          Save bio
        </Button>
      </div>
      <span id="profile-bio-note" className="sh-profile-count">
        {length} of {BIO_LIMIT} characters. One line, shown under your name.
      </span>
    </form>
  )
}
