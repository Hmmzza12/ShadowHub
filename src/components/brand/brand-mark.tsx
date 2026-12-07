import logoIcon from '@/assets/brand/logo-icon.png'
import logoWord from '@/assets/brand/logo-word-dark.png'
import logoWordLight from '@/assets/brand/logo-word-light.png'
import './brand-mark.css'

/** Only the wordmark, for the page's colour (the first-launch logo shows it under the icon). */
export function BrandWord() {
  return (
    <span className="sh-brand sh-brand--large" aria-hidden="true">
      <img
        className="sh-brand__word sh-brand__word--on-dark"
        src={logoWord}
        alt=""
      />
      <img
        className="sh-brand__word sh-brand__word--on-light"
        src={logoWordLight}
        alt=""
      />
    </span>
  )
}

/**
 * The SHADOW HUB icon (logo-icon.png, 512 px) and wordmark from the owner's original logo
 * (transparent PNG). The light-on-dark wordmark is used on every dark palette; Aurora Silver (D61), the
 * light one, uses the dark-on-light wordmark (shown by CSS, so there is no flash). The
 * Windows icon set in src-tauri/icons is generated from the same logo.
 */
export function BrandMark({ size = 'small' }: { size?: 'small' | 'large' }) {
  return (
    <span
      className={`sh-brand sh-brand--${size}`}
      role="img"
      aria-label="SHADOW HUB"
    >
      <img className="sh-brand__icon" src={logoIcon} alt="" />
      <img
        className="sh-brand__word sh-brand__word--on-dark"
        src={logoWord}
        alt=""
      />
      <img
        className="sh-brand__word sh-brand__word--on-light"
        src={logoWordLight}
        alt=""
      />
    </span>
  )
}
