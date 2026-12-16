import { Link } from '@tanstack/react-router'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { ProfileAvatar, ProfileBanner } from '@/features/profile/profile-avatar'
import { ProfileNumbers } from '@/features/profile/profile-numbers'
import { RarestAchievements } from '@/features/profile/rarest-achievements'
import { useProfile } from '@/features/profile/use-profile'
import { byHandSuffix } from '@/lib/profile-ipc'
import { hoursText } from '@/lib/stats-ipc'
import { TvHints } from './tv-hints'
import './tv.css'
import './tv-profile.css'

/**
 * The profile on the TV (round 2, part 3), reached from the avatar in the header: banner, round picture,
 * name, the pinned games and the numbers. Local to this PC; it is changed on the desktop, in Settings.
 */
export function TvProfile() {
  const profile = useProfile()
  const view = profile.data
  return (
    <section className="tv-screen" aria-label="Profile">
      <div className="tv-profile">
        <div className="tv-profile__hero">
          <ProfileBanner profile={view} />
          <div className="tv-profile__who">
            <ProfileAvatar profile={view} className="tv-profile__avatar" />
            <div>
              <h1 className="tv-profile__name">{view?.name ?? 'This PC'}</h1>
              <span className="tv-profile__sub">
                {view?.bio ??
                  'Only on this PC. Change it on the desktop, in Settings › Profile.'}
              </span>
            </div>
          </div>
        </div>
        {view ? (
          <ProfileNumbers stats={view.stats} className="tv-profile__numbers" />
        ) : null}
        <div className="tv-menu-group__label">SHOWCASE</div>
        {view && view.showcase.length > 0 ? (
          <ul className="tv-profile__showcase" aria-label="Showcase">
            {view.showcase.map((game, index) => (
              <li key={game.gameId}>
                <Link
                  to="/tv/game/$gameId"
                  params={{ gameId: game.gameId }}
                  className="tv-profile__game"
                  data-focus-default={index === 0 || undefined}
                >
                  <span className="tv-profile__cover" aria-hidden="true">
                    {game.coverId ? (
                      <CachedArtwork id={game.coverId} alt="" fallback={null} />
                    ) : null}
                  </span>
                  <span className="tv-profile__game-text">
                    <b>{game.title}</b>
                    <span>{hoursText(game.playedMs)}</span>
                    {game.achievementTotal > 0 ? (
                      <span>
                        {game.achievementUnlocked} of {game.achievementTotal}{' '}
                        achievements{byHandSuffix(game.achievementSource)}
                      </span>
                    ) : null}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <div className="tv-profile__empty" data-focus-default tabIndex={0}>
            Pin up to three games on the desktop, in Settings › Profile, and
            they show here.
          </div>
        )}
        {view && view.rarest.length > 0 ? (
          <RarestAchievements
            items={view.rarest}
            className="tv-profile__rarest"
          />
        ) : null}
      </div>
      <TvHints
        hints={[
          { action: 'move', label: 'Move' },
          { action: 'confirm', label: 'Open' },
          { action: 'back', label: 'Back' },
        ]}
      />
    </section>
  )
}
