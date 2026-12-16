import { Link } from '@tanstack/react-router'
import { ProfileAvatar } from '@/features/profile/profile-avatar'
import { useProfile } from '@/features/profile/use-profile'
import {
  ago,
  useProfileState,
  type ProfileState,
} from '@/features/shell/shell-data'
import { PlusBadge } from './plus-badge'
import './shell.css'

function describe(state: ProfileState): {
  name: string
  status: string
  dot: 'saves' | 'warning' | null
} {
  switch (state.kind) {
    case 'local':
      // The beta has no Cloud, so there is nothing to call "local only".
      return {
        name: 'This PC',
        status: __BETA__ ? '' : 'Local only',
        dot: null,
      }
    case 'free':
      return { name: state.name, status: 'Free account · Cloud off', dot: null }
    case 'offline':
      return {
        name: state.name,
        status: 'Cloud paused · offline',
        dot: 'warning',
      }
    case 'cloud':
    case 'plus': {
      const plan = state.kind === 'plus' ? 'Cloud Plus' : 'Cloud'
      return {
        name: state.name,
        status: state.lastSync
          ? `${plan} · Synced ${ago(state.lastSync)}`
          : `${plan} · Not synced yet`,
        dot: 'saves',
      }
    }
  }
}

/**
 * Pinned at the bottom of the sidebar (Batch C). Signed out is a complete state: every local
 * feature works and the only Cloud mention is "Sign in".
 */
export function ProfileCard({ state: given }: { state?: ProfileState }) {
  const live = useProfileState()
  const state = given ?? live
  const mine = useProfile().data
  const { name: described, status, dot } = describe(state)
  // The name the person chose; before that, what the account or this PC is called.
  const name = mine?.name ?? described
  return (
    <div className="sh-profile" title={status ? `${name} · ${status}` : name}>
      <Link
        to="/settings"
        search={{ page: 'profile' }}
        className="sh-profile__me"
        aria-label={`${name}, your profile`}
      >
        <ProfileAvatar
          profile={mine}
          fallbackName={described}
          className="sh-profile__avatar"
        />
        <span className="sh-profile__text">
          <span className="sh-profile__who">
            <span className="sh-profile__name">{name}</span>
            <PlusBadge state={state} />
          </span>
          <span className="sh-profile__status">
            {dot ? (
              <span className={`sh-dot sh-dot--${dot}`} aria-hidden="true" />
            ) : null}
            {status}
          </span>
        </span>
      </Link>
      {state.kind === 'local' ? (
        <Link
          to="/settings"
          search={{ page: 'account' }}
          className="sh-profile__action"
        >
          Sign in
        </Link>
      ) : null}
    </div>
  )
}
