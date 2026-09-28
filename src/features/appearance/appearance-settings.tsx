import { type CSSProperties, type ChangeEvent, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import {
  appearanceIpc,
  type AppearanceUpdate,
  type LibraryLayout,
  type ThemeDefinition,
  type ThemeImportFile,
} from '@/lib/appearance-ipc'
import { useAppearance } from './appearance-context'

const layouts: Array<{
  id: LibraryLayout
  label: string
  description: string
}> = [
  {
    id: 'cover_grid',
    label: 'Cover grid',
    description: 'Artwork-first cards in a responsive grid.',
  },
  {
    id: 'detailed_list',
    label: 'Detailed list',
    description: 'Wide rows with source and installation context.',
  },
  {
    id: 'compact_list',
    label: 'Compact list',
    description: 'Dense rows for scanning a large collection.',
  },
]

export function AppearanceSettings() {
  const { appearance, isPending, isError, replace } = useAppearance()
  const [removeId, setRemoveId] = useState<string | null>(null)
  const [importMessage, setImportMessage] = useState<string | null>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const save = useMutation({
    mutationFn: appearanceIpc.update,
    onSuccess: replace,
  })
  const restore = useMutation({
    mutationFn: appearanceIpc.restoreDefaults,
    onSuccess: replace,
  })
  const remove = useMutation({
    mutationFn: appearanceIpc.removeTheme,
    onSuccess: (next) => {
      setRemoveId(null)
      replace(next)
    },
  })
  const install = useMutation({
    mutationFn: appearanceIpc.importTheme,
    onSuccess: (next) => {
      replace(next)
      setImportMessage('Custom theme installed. Select it below to apply it.')
      if (folderInput.current) folderInput.current.value = ''
    },
  })

  function update(changes: Partial<AppearanceUpdate>) {
    save.mutate({
      themeId: appearance.resolvedThemeId,
      libraryLayout: appearance.libraryLayout,
      tileSize: appearance.tileSize,
      reduceMotion: appearance.reduceMotion,
      ...changes,
    })
  }

  async function importFiles(event: ChangeEvent<HTMLInputElement>) {
    setImportMessage(null)
    install.reset()
    const files = Array.from(event.target.files ?? [])
    if (files.length === 0) return
    try {
      const encoded = await Promise.all(files.map(encodeThemeFile))
      install.mutate(encoded)
    } catch {
      setImportMessage('The selected theme files could not be read.')
    }
  }

  return (
    <section
      className="settings-panel appearance-settings"
      aria-labelledby="appearance-title"
    >
      <div className="settings-panel-heading">
        <div>
          <p className="eyebrow">Interface</p>
          <h2 id="appearance-title">Appearance</h2>
        </div>
        {isPending ? <span role="status">Loading…</span> : null}
      </div>

      {isError ? (
        <p className="form-error" role="alert">
          Saved appearance preferences could not be loaded. Shadow Dark is in
          use for this session.
        </p>
      ) : null}
      {appearance.fellBack ? (
        <p className="form-error" role="status">
          The saved theme is missing or invalid. Shadow Dark is in use; choose a
          theme to repair the preference.
        </p>
      ) : null}
      {appearance.warnings.map((warning) => (
        <p className="form-error" role="status" key={warning}>
          {warning}
        </p>
      ))}

      <fieldset className="appearance-fieldset" disabled={save.isPending}>
        <legend>Theme</legend>
        <div className="theme-options">
          {appearance.themes.map((theme) => (
            <ThemeOption
              key={theme.id}
              theme={theme}
              selected={appearance.resolvedThemeId === theme.id}
              onSelect={() => update({ themeId: theme.id })}
              onRemove={theme.builtin ? undefined : () => setRemoveId(theme.id)}
            />
          ))}
        </div>
      </fieldset>

      <fieldset className="appearance-fieldset" disabled={save.isPending}>
        <legend>Library layout</legend>
        <div className="layout-options">
          {layouts.map((layout) => (
            <label key={layout.id} className="layout-option">
              <input
                type="radio"
                name="library-layout"
                value={layout.id}
                checked={appearance.libraryLayout === layout.id}
                onChange={() => update({ libraryLayout: layout.id })}
              />
              <span>
                <strong>{layout.label}</strong>
                <small>{layout.description}</small>
              </span>
            </label>
          ))}
        </div>
        <label className="tile-size-control" htmlFor="tile-size">
          <span>Cover size</span>
          <output htmlFor="tile-size">{appearance.tileSize}px</output>
          <input
            id="tile-size"
            type="range"
            min="120"
            max="280"
            step="8"
            value={appearance.tileSize}
            disabled={appearance.libraryLayout !== 'cover_grid'}
            onChange={(event) =>
              update({ tileSize: Number(event.target.value) })
            }
          />
        </label>
      </fieldset>

      <label className="setting-toggle">
        <input
          type="checkbox"
          checked={appearance.reduceMotion}
          disabled={save.isPending}
          onChange={(event) => update({ reduceMotion: event.target.checked })}
        />
        <span>
          <strong>Reduce motion</strong>
          <small>
            Disable nonessential interface transitions and animation.
          </small>
        </span>
      </label>

      <div className="theme-management">
        <div>
          <h3>Custom themes</h3>
          <p className="field-help">
            Import a folder containing theme.json, optional theme.css, and
            validated local assets. Remote CSS and executable content are
            rejected.
          </p>
        </div>
        <div className="form-actions">
          <label className="file-action">
            Import theme folder
            <input
              ref={folderInput}
              className="sr-only"
              type="file"
              multiple
              onChange={(event) => void importFiles(event)}
              {...({ webkitdirectory: '' } as Record<string, string>)}
            />
          </label>
          <button
            type="button"
            className="text-action"
            disabled={restore.isPending}
            onClick={() => restore.mutate()}
          >
            Restore defaults
          </button>
        </div>
        {importMessage ? (
          <p className="form-success" role="status">
            {importMessage}
          </p>
        ) : null}
        {install.isError ? (
          <p className="form-error" role="alert">
            {safeError(
              install.error,
              'The custom theme could not be installed.',
            )}
          </p>
        ) : null}
        {save.isError ? (
          <p className="form-error" role="alert">
            {safeError(
              save.error,
              'Appearance preferences could not be saved.',
            )}
          </p>
        ) : null}
        {restore.isError ? (
          <p className="form-error" role="alert">
            Appearance defaults could not be restored.
          </p>
        ) : null}
      </div>

      {removeId ? (
        <div
          className="removal-confirmation"
          role="group"
          aria-label="Confirm theme removal"
        >
          <p>
            Remove this custom theme from the current data folder? This cannot
            be undone.
          </p>
          {remove.isError ? (
            <p className="form-error" role="alert">
              {safeError(
                remove.error,
                'The custom theme could not be removed.',
              )}
            </p>
          ) : null}
          <div className="form-actions">
            <button
              className="danger-action"
              type="button"
              disabled={remove.isPending}
              onClick={() => remove.mutate(removeId)}
            >
              {remove.isPending ? 'Removing…' : 'Confirm removal'}
            </button>
            <button
              className="text-action"
              type="button"
              disabled={remove.isPending}
              onClick={() => setRemoveId(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </section>
  )
}

function ThemeOption({
  theme,
  selected,
  onSelect,
  onRemove,
}: {
  theme: ThemeDefinition
  selected: boolean
  onSelect: () => void
  onRemove?: () => void
}) {
  return (
    <div
      className="theme-option"
      data-theme-preview={theme.id}
      style={theme.tokens as CSSProperties}
    >
      <label>
        <input
          type="radio"
          name="theme"
          checked={selected}
          onChange={onSelect}
        />
        <span className="theme-swatch" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="theme-copy">
          <strong>
            {theme.name}
            {selected ? <em className="theme-active">Active</em> : null}
          </strong>
          <small>{theme.description}</small>
          <small>
            {theme.builtin
              ? 'Built in'
              : `${theme.author || 'Unknown author'} · v${theme.version}`}
          </small>
        </span>
      </label>
      {onRemove ? (
        <button
          type="button"
          className="text-action danger"
          onClick={onRemove}
          aria-label={`Remove ${theme.name}`}
        >
          Remove
        </button>
      ) : null}
    </div>
  )
}

async function encodeThemeFile(file: File): Promise<ThemeImportFile> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 32_768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32_768))
  }
  return {
    path: file.webkitRelativePath || file.name,
    contentsBase64: btoa(binary),
  }
}

function safeError(error: unknown, fallback: string) {
  return typeof error === 'string' && error.length > 0 ? error : fallback
}
