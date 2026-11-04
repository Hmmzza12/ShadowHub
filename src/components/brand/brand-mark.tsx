import logoIcon from '@/assets/brand/logo-icon.png'
import logoWord from '@/assets/brand/logo-word-dark.png'
import './brand-mark.css'

/**
 * The SHADOW HUB icon and wordmark from the owner's logo board (transparent PNG). Both launch
 * themes are dark, so the light-on-dark wordmark is used; the Windows icon stays app-icon.svg.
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
