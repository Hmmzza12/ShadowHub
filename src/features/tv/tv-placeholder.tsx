import { TvHints } from './tv-hints'
import './tv.css'

/** Collections and Saves get their TV screens in part B; until then the tab says so. */
export function TvPlaceholder({ title }: { title: 'Collections' | 'Saves' }) {
  return (
    <section className="tv-screen" aria-label={title}>
      <div className="tv-empty" data-focus-default tabIndex={0}>
        <span className="tv-empty__icon" aria-hidden="true">
          {title === 'Collections' ? '▤' : '⟲'}
        </span>
        <h1>{title}</h1>
        <p>
          {title === 'Collections'
            ? 'Your collections are on the desktop for now. Add a game to one from its ≡ menu.'
            : 'Saves are on the desktop for now. A game’s saves are on its details page.'}
        </p>
      </div>
      <TvHints
        hints={[
          { action: 'back', label: 'Back' },
          { action: 'menu', label: 'Menu' },
        ]}
      />
    </section>
  )
}
