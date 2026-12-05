import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import { Segmented } from '@/features/settings/settings-controls'
import { manualIpc } from '@/lib/manual-ipc'
import { metadataIpc, type Artwork } from '@/lib/metadata-ipc'
import { cn } from '@/lib/utils'
import { CachedArtwork } from './cached-artwork'
import './media-editor.css'

type Kind = 'cover' | 'hero' | 'logo' | 'icon'

const KINDS: readonly (readonly [Kind, string])[] = [
  ['cover', 'Cover'],
  ['hero', 'Background'],
  ['logo', 'Logo'],
  ['icon', 'Icon'],
]

/** Where an image came from, in words: the store, the launcher, or the person. */
function sourceLabel(art: Pick<Artwork, 'attribution' | 'manual'>) {
  return art.manual ? 'Your image' : art.attribution
}

/**
 * The media editor (D55, LibraryTools H2): one tab per kind, the image in use at its real shape,
 * the images a store or launcher supplied (each grouped under its source), your own file, and back
 * to automatic. Images are checked before they are saved; nothing is fetched from a link.
 */
export function MediaEditor({
  gameId,
  title,
  onClose,
}: {
  gameId: string
  title: string
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [kind, setKind] = useState<Kind>('cover')
  const details = useQuery({
    queryKey: ['metadata', 'details', gameId],
    queryFn: () => metadataIpc.details(gameId),
    retry: false,
  })
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['metadata'] })
    void queryClient.invalidateQueries({ queryKey: ['library'] })
  }
  const choose = useMutation({
    mutationFn: (id: string) => metadataIpc.selectArtwork(id),
    onSettled: refresh,
  })
  const own = useMutation({
    mutationFn: async () => {
      const path = await manualIpc.pickCover()
      if (!path) return
      await metadataIpc.setArtworkFromFile(gameId, kind, path)
    },
    onSettled: refresh,
  })
  const reset = useMutation({
    mutationFn: () => metadataIpc.resetArtwork(gameId, kind),
    onSettled: refresh,
  })
  const busy = choose.isPending || own.isPending || reset.isPending
  const error = choose.error ?? own.error ?? reset.error

  const all = (details.data?.artwork ?? []).filter((art) => art.kind === kind)
  const inUse = all.find((art) => art.selected) ?? null
  const groups = new Map<string, Artwork[]>()
  for (const art of all) {
    const label = sourceLabel(art)
    groups.set(label, [...(groups.get(label) ?? []), art])
  }
  const tabLabel = KINDS.find(([id]) => id === kind)![1]

  return (
    <ModalDialog
      open
      title={`${title} · Artwork`}
      layout="wide"
      onCancel={onClose}
      actions={
        <Button variant="ghost" data-safe-choice onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="sh-media">
        <Segmented
          label="Kind of image"
          value={kind}
          options={KINDS}
          onChange={(next) => {
            choose.reset()
            own.reset()
            reset.reset()
            setKind(next)
          }}
        />
        <div className="sh-media__body">
          <section className="sh-media__use" aria-label="In use">
            <span className="sh-section-label">IN USE</span>
            <div className={cn('sh-media__frame', `sh-media__frame--${kind}`)}>
              {inUse ? (
                <CachedArtwork
                  id={inUse.relativePath ? inUse.id : undefined}
                  preview={inUse.relativePath ? undefined : inUse.sourceUrl}
                  alt={`${title} ${tabLabel.toLowerCase()} in use`}
                  className="sh-media__image"
                />
              ) : (
                <span className="sh-media__generated">
                  <b aria-hidden="true">{title}</b>
                  <span>Generated title tile</span>
                </span>
              )}
            </div>
            <p className="sh-media__credit">
              {inUse
                ? inUse.manual
                  ? 'Your choice'
                  : `From ${inUse.attribution}`
                : 'Nothing was found, so the title is shown.'}
            </p>
            <Button
              variant="secondary"
              busy={reset.isPending}
              busyLabel="Restoring…"
              disabled={busy || !all.some((art) => art.manual)}
              onClick={() => reset.mutate()}
            >
              Back to automatic
            </Button>
          </section>
          <section className="sh-media__choices" aria-label="Choices">
            <div className="sh-media__bar">
              <Button
                variant="primary"
                busy={own.isPending}
                busyLabel="Checking…"
                disabled={busy}
                onClick={() => own.mutate()}
              >
                Choose a file…
              </Button>
              <span className="sh-set-note">
                PNG, JPEG or WebP up to 20 MB. Images are checked before they’re
                saved.
              </span>
            </div>
            {error ? (
              <p className="sh-set-error" role="alert">
                {typeof error === 'string' && error
                  ? error
                  : 'That did not work. Try again.'}
              </p>
            ) : null}
            {all.length === 0 ? (
              <p className="sh-set-note">
                No store or launcher has supplied a {tabLabel.toLowerCase()} for
                this game. Choose a file, or leave the generated tile.
              </p>
            ) : null}
            {[...groups].map(([label, items]) => (
              <div key={label} className="sh-media__group">
                <span className="sh-section-label">
                  {label === 'Your image'
                    ? `YOUR IMAGES · ${items.length}`
                    : `FROM ${label.toUpperCase()} · ${items.length}`}
                </span>
                <ul className="sh-media__grid" aria-label={label}>
                  {items.map((art) => (
                    <li key={art.id}>
                      <button
                        type="button"
                        className={cn(
                          'sh-media__thumb',
                          `sh-media__thumb--${kind}`,
                        )}
                        aria-pressed={art.selected}
                        aria-label={`${label} ${tabLabel.toLowerCase()}${art.selected ? ', in use' : ''}`}
                        disabled={busy}
                        onClick={() => !art.selected && choose.mutate(art.id)}
                      >
                        <CachedArtwork
                          id={art.relativePath ? art.id : undefined}
                          preview={art.relativePath ? undefined : art.sourceUrl}
                          alt=""
                          className="sh-media__image"
                        />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <p className="sh-media__note">
              SteamGridDB results need your own key (Settings › Metadata &
              artwork). IGDB results appear once our IGDB partnership is
              confirmed.
            </p>
          </section>
        </div>
      </div>
    </ModalDialog>
  )
}
