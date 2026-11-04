import logoIcon from '@/assets/brand/logo-icon.png'
import logoWord from '@/assets/brand/logo-word-dark.png'
import './brand-mark.css'

/**
 * The SHADOW HUB icon (logo-icon.png, 512 px) and wordmark from the owner's original logo
 * (transparent PNG). Both launch themes are dark, so the light-on-dark wordmark is used. The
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
      <img className="sh-brand__word" src={logoWord} alt="" />
    </span>
  )
}
