import { useId } from 'react'

/**
 * D66 (8): the small shield on a game's Saves card. It is steady (full, with its check) and only
 * moves when a backup has just finished: the fill rises, the check draws, the copies count pops.
 * The moving parts carry data attributes that the backup-done moment looks for.
 */
export function BackupShield() {
  const clip = useId()
  return (
    <svg
      className="sh-shield"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <defs>
        <clipPath id={clip}>
          <path d="M12 2.5l8 3v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10v-6z" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <rect
          data-shield-level
          x="3"
          y="2"
          width="18"
          height="21"
          fill="currentColor"
          opacity="0.28"
        />
      </g>
      <path
        d="M12 2.5l8 3v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10v-6z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        data-shield-check
        d="M8.4 12.2l2.5 2.6 4.8-5.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
