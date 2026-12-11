import { useId } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { executableIpc, type ExecutableChoice } from '@/lib/executable-ipc'
import type { LibraryItem } from '@/lib/ipc'
import { formatBytes } from './details-data'

/** The path as it reads best under the folder: `Binaries\Win64\Game.exe`, or the whole path when it is elsewhere. */
function shown(path: string, folder: string | null | undefined) {
  if (!folder) return path
  const root = folder.replace(/[\\/]+$/, '')
  return path.toLowerCase().startsWith(`${root.toLowerCase()}\\`)
    ? path.slice(root.length + 1)
    : path
}

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path

/**
 * D96: the programs the folder scan found in a game's folder, best guess first (RECOMMENDED), with the ones it
 * left out and why (crash handlers, uninstallers, anti-cheat). Choosing one is remembered for this game and is
 * what Play starts; choosing the recommended one goes back to the best guess. Nothing is shown for a game with
 * no folder scan (a store game, or one added by hand).
 */
export function GameFile({
  game,
  folder,
}: {
  game: LibraryItem
  folder: string | null | undefined
}) {
  const client = useQueryClient()
  const heading = useId()
  const programs = useQuery({
    queryKey: ['executables', game.id],
    queryFn: () => executableIpc.list(game.id),
    retry: false,
  })
  const found = programs.data ?? []
  const skipped = useQuery({
    queryKey: ['executables', 'skipped', game.id],
    queryFn: () => executableIpc.skipped(game.id),
    enabled: found.length > 0,
    retry: false,
  })
  const choose = useMutation({
    mutationFn: (program: ExecutableChoice) =>
      executableIpc.choose(
        program.associationId,
        program.recommended ? null : program.path,
      ),
    onSettled: () =>
      client.invalidateQueries({ queryKey: ['executables', game.id] }),
  })
  if (found.length === 0) return null
  const picked = found.find((program) => program.chosen) ?? found[0]
  return (
    <section className="sh-props__sec" aria-labelledby={heading}>
      <h3 id={heading} className="sh-props__label">
        Game file · {found.length} found in this folder
      </h3>
      <div
        role="radiogroup"
        aria-labelledby={heading}
        className="sh-props__exes"
      >
        {found.map((program) => (
          <label
            key={program.path}
            className="sh-props__exe"
            data-on={program === picked || undefined}
          >
            <input
              type="radio"
              name={`game-file-${game.id}`}
              checked={program === picked}
              disabled={choose.isPending}
              onChange={() => choose.mutate(program)}
            />
            <span className="sh-props__exe-name">
              <b>{shown(program.path, folder)}</b>
              <span>
                {' · '}
                {formatBytes(program.sizeBytes)}
                {program.hasIcon ? ' · has its own icon' : ''}
              </span>
            </span>
            {program.recommended ? (
              <span className="sh-props__tag">RECOMMENDED</span>
            ) : null}
          </label>
        ))}
        {(skipped.data ?? []).map((program) => (
          <div key={program.path} className="sh-props__exe" data-skipped="">
            <input type="radio" disabled aria-label={fileName(program.path)} />
            <span className="sh-props__exe-name">
              <b>{shown(program.path, folder)}</b>
            </span>
            <span className="sh-props__tag sh-props__tag--skip">
              Skipped · {program.reason}
            </span>
          </div>
        ))}
      </div>
      <p className="sh-props__note">
        Picked the wrong one? Choose another and SHADOW HUB remembers it for
        this game.
      </p>
      {choose.isError ? (
        <p role="alert" className="sh-props__error">
          That choice could not be saved.
        </p>
      ) : null}
    </section>
  )
}
