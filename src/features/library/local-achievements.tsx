import { useState } from 'react'
import type { AchievementItem } from '@/lib/achievement-ipc'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  localAchievementIpc as ipc,
  type Binding,
  type LocalPack,
  type LocalAudit,
  type LocalRule,
} from '@/lib/local-achievement-ipc'

export function LocalAchievements({
  gameId,
  gameTitle,
}: {
  gameId?: string
  gameTitle?: string
}) {
  const client = useQueryClient()
  const [path, setPath] = useState('')
  const [update, setUpdate] = useState(false)
  const [pack, setPack] = useState('')
  const [profile, setProfile] = useState('')
  const [remove, setRemove] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const view = useQuery({
    queryKey: ['local-achievements', gameId ?? null],
    queryFn: () => ipc.view(gameId ?? null),
    retry: false,
    refetchInterval: gameId ? 5000 : false,
  })
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ['local-achievements'] })
    await client.invalidateQueries({ queryKey: ['achievements'] })
    await client.invalidateQueries({ queryKey: ['library'] })
  }
  const action = useMutation({
    mutationFn: async (operation: 'install' | 'bind' | 'remove') => {
      if (operation === 'install') await ipc.install(path.trim(), update)
      if (operation === 'bind' && gameId)
        await ipc.bind(pack, gameId, profile.trim())
      if (operation === 'remove' && remove) await ipc.remove(remove)
    },
    onSuccess: async () => {
      setNotice(
        'Saved. New profile providers appear in the achievement selector after restart.',
      )
      setRemove(null)
      await refresh()
    },
  })
  return (
    <section className="settings-panel" aria-label="Local achievement packs">
      <h3>Local achievement packs</h3>
      {gameTitle && <p>Game: {gameTitle}</p>}
      <p>
        Supported through compatible local achievement packs/adapters. LOCAL and
        CUSTOM evidence never becomes an official platform unlock.
      </p>
      {!gameId && (
        <form
          className="settings-form"
          onSubmit={(e) => {
            e.preventDefault()
            action.mutate('install')
          }}
        >
          <label>
            Local .shadowpack file
            <input
              required
              value={path}
              maxLength={32767}
              onChange={(e) => setPath(e.target.value)}
            />
          </label>
          <p className="field-help">
            API v2 declarative rules only. Exact file approval is separate.
            Updates revoke all prior file grants and retain unlock history.
          </p>
          <label>
            <input
              type="checkbox"
              checked={update}
              onChange={(e) => setUpdate(e.target.checked)}
            />
            Update an installed pack
          </label>
          <button disabled={action.isPending || !path.trim()}>
            Validate and install pack
          </button>
        </form>
      )}
      {view.isPending && <p role="status">Loading local packs…</p>}
      {view.isError && (
        <p role="alert">
          Local pack configuration could not be read.{' '}
          <button onClick={() => void view.refetch()}>Retry</button>
        </p>
      )}
      {view.data?.packs.length === 0 && (
        <p>
          No packs installed. Install a compatible local package in Settings.
          Custom achievements can be created below.
        </p>
      )}
      {gameId && (
        <form
          className="settings-form"
          onSubmit={(e) => {
            e.preventDefault()
            action.mutate('bind')
          }}
        >
          <label>
            Installed pack
            <select
              required
              value={pack}
              onChange={(e) => setPack(e.target.value)}
            >
              <option value="">Choose a pack</option>
              {view.data?.packs
                .filter((p) => !p.removed)
                .map(({ pack: p }) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · v{p.version}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Profile / save slot
            <input
              required
              maxLength={80}
              value={profile}
              onChange={(e) => setProfile(e.target.value)}
            />
          </label>
          <p className="field-help">
            Use the exact profile identifier in the approved file. Profiles are
            never combined. Incompatible game associations are rejected.
          </p>
          <button disabled={action.isPending || !pack || !profile.trim()}>
            Add profile binding
          </button>
        </form>
      )}
      {!gameId &&
        view.data?.packs.map(({ pack: p, removed }) => (
          <details key={p.id} className="extension-row">
            <summary>
              {p.name} ·{' '}
              {removed ? 'Removed — history retained' : `v${p.version}`} ·{' '}
              {p.rules.length} rules
            </summary>
            <p>
              Author: {p.author}. API {p.apiVersion}.
            </p>
            <p>
              Compatible associations:{' '}
              {p.compatibleGames
                .map((c) => `${c.sourceInstanceId} / ${c.externalId}`)
                .join(', ')}
            </p>
            <p>
              Open a compatible game’s details to select its profile and approve
              files. No continuous monitoring; manual/post-session refresh only.
            </p>
            {!removed && (
              <button onClick={() => setRemove(p.id)}>Remove local pack</button>
            )}
          </details>
        ))}
      {remove && (
        <div role="group" aria-label="Confirm pack removal">
          <p>
            Remove this pack and revoke its file access? Historical unlocks and
            versions stay available.
          </p>
          <button
            disabled={action.isPending}
            onClick={() => action.mutate('remove')}
          >
            Confirm pack removal
          </button>
          <button onClick={() => setRemove(null)}>Keep pack</button>
        </div>
      )}
      {view.data?.bindings.map((b) => {
        const p = view.data.packs.find((p) => p.pack.id === b.packId)
        return p ? (
          <BindingCard
            key={`${b.id}-${b.generation}`}
            binding={b}
            gameTitle={view.data.gameTitles[b.gameId] ?? b.gameId}
            pack={p.pack}
            removed={p.removed}
            audit={view.data.audit.filter((a) => a.bindingId === b.id)}
            items={view.data.items[b.id] ?? []}
            refresh={refresh}
          />
        ) : (
          <p key={b.id} role="alert">
            Invalid pack for profile {b.profile}; cached achievements remain
            available.
            <button
              onClick={() => {
                void ipc
                  .configure(b.id, {}, false, false)
                  .then(refresh)
                  .catch((error) =>
                    setNotice(`Revocation failed: ${String(error)}`),
                  )
              }}
            >
              Revoke inaccessible pack
            </button>
          </p>
        )
      })}
      {gameId && <CustomEditor gameId={gameId} refresh={refresh} />}
      {action.isPending && <p role="status">Applying pack change…</p>}
      {action.isError && (
        <p role="alert">
          {String(action.error)}. Check the pack, game compatibility and
          selected profile; no permission was assumed.
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  )
}
function BindingCard({
  binding: b,
  gameTitle,
  pack,
  removed,
  audit,
  items,
  refresh,
}: {
  binding: Binding
  gameTitle: string
  pack: LocalPack
  removed: boolean
  audit: LocalAudit[]
  items: AchievementItem[]
  refresh: () => Promise<void>
}) {
  let initial: Record<string, { path: string }> = {}
  try {
    const parsed: unknown = JSON.parse(b.grantsJson)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      initial = Object.fromEntries(
        Object.entries(parsed).filter(
          (entry): entry is [string, { path: string }] =>
            Boolean(entry[1]) &&
            typeof entry[1] === 'object' &&
            'path' in entry[1] &&
            typeof entry[1].path === 'string',
        ),
      )
    }
  } catch {
    /* Invalid grants never imply permission. */
  }
  const [paths, setPaths] = useState<Record<string, string>>(
    Object.fromEntries(Object.entries(initial).map(([id, g]) => [id, g.path])),
  )
  const [confirmed, setConfirmed] = useState(false)
  const [manual, setManual] = useState<string | null>(null)
  const [page, setPage] = useState(0)
  const [historyPage, setHistoryPage] = useState(0)
  const historical = items.filter(
    (item) =>
      item.state === 'unlocked' &&
      !pack.rules.some((rule) => rule.id === item.id),
  )
  const action = useMutation({
    mutationFn: async (op: 'approve' | 'revoke' | 'refresh' | 'manual') => {
      if (op === 'approve') await ipc.configure(b.id, paths, true, confirmed)
      if (op === 'revoke') await ipc.configure(b.id, {}, false, false)
      if (op === 'refresh') await ipc.evaluate(b.id)
      if (op === 'manual' && manual) await ipc.unlock(b.id, manual)
    },
    onSuccess: async () => {
      setManual(null)
      setConfirmed(false)
      await refresh()
    },
    onError: () => refresh(),
  })
  return (
    <details className="extension-row">
      <summary>
        {b.custom ? 'CUSTOM' : 'LOCAL'} · {pack.name} · profile {b.profile} ·{' '}
        {b.status}
      </summary>
      <p>
        Game: {gameTitle}. Provider: {b.id}. {pack.author} · pack v
        {pack.version}.{' '}
        {b.enabled ? 'File grants active' : 'No active file permission'}.
      </p>
      <p>
        Last evaluation:{' '}
        {b.lastEvaluatedAt
          ? new Date(b.lastEvaluatedAt).toLocaleString()
          : 'Never'}
        . Manual and tracked-session-end refresh only. Two stable observations
        are required before automatic unlock; refresh again after at least one
        second if waiting.
      </p>
      {!removed && (
        <fieldset disabled={action.isPending}>
          <legend>Exact file approval</legend>
          {pack.observations.map((o) => (
            <label className="settings-form" key={o.id}>
              {o.label} · {o.format}
              <span>{o.reason}</span>
              <input
                required
                maxLength={32767}
                value={paths[o.id] ?? ''}
                onChange={(e) => {
                  setConfirmed(false)
                  setPaths({ ...paths, [o.id]: e.target.value })
                }}
              />
              <span className="field-help">
                Profile selector: {o.profileSelector}. Approved exact local file
                only; no directories or wildcards.
              </span>
            </label>
          ))}
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            I approve only these exact files for this game, pack and profile.
          </label>
          <div className="form-actions">
            <button
              disabled={
                !confirmed ||
                pack.observations.some((o) => !paths[o.id]?.trim())
              }
              onClick={() => action.mutate('approve')}
            >
              Approve files and enable
            </button>
            <button onClick={() => action.mutate('revoke')}>
              Disable and revoke files
            </button>
            <button
              disabled={!b.enabled}
              onClick={() => action.mutate('refresh')}
            >
              Evaluate local rules
            </button>
          </div>
        </fieldset>
      )}
      <details>
        <summary>Rules and unlock explanations</summary>
        {pack.rules.slice(page * 20, page * 20 + 20).map((r) => {
          const a = audit.find((a) => a.achievementId === r.id)
          const item = items.find((i) => i.id === r.id)
          const hidden = r.hidden && item?.state !== 'unlocked'
          return (
            <article className="extension-row" key={r.id}>
              <LocalIcon name={r.icon} />
              <strong>{hidden ? 'Hidden local achievement' : r.name}</strong>
              {items
                .filter((i) => i.id === r.id)
                .map((i) => (
                  <p key={i.id}>
                    {i.state.toUpperCase()}
                    {i.userCorrected ? ' · User correction' : ''}
                    {i.progressCurrent !== null && i.progressTarget !== null
                      ? ` · ${i.progressCurrent} / ${i.progressTarget}`
                      : ''}
                  </p>
                ))}
              <p>
                {hidden ? 'Details are revealed after unlock.' : r.description}{' '}
                · rule v{r.version}
              </p>
              {a || item?.state === 'unlocked' ? (
                <UnlockExplanation
                  bindingId={b.id}
                  achievementId={r.id}
                  cached={a}
                />
              ) : (
                <p>
                  No local unlock audit. Check the provider’s achievement list
                  for current progress or user corrections.
                </p>
              )}
              {b.custom && r.condition.kind === 'manual' && !removed && (
                <button onClick={() => setManual(r.id)}>
                  Unlock custom achievement
                </button>
              )}
            </article>
          )
        })}
        <div className="form-actions">
          <button disabled={page === 0} onClick={() => setPage(page - 1)}>
            Previous rules
          </button>
          <span>Page {page + 1}</span>
          <button
            disabled={(page + 1) * 20 >= pack.rules.length}
            onClick={() => setPage(page + 1)}
          >
            Next rules
          </button>
        </div>
        {historical
          .slice(historyPage * 20, historyPage * 20 + 20)
          .map((item) => (
            <article key={item.id}>
              <p>
                Historical unlock: {item.id}. Rule unavailable in the current
                pack; prior evidence retained.
              </p>
              <UnlockExplanation
                bindingId={b.id}
                achievementId={item.id}
                cached={audit.find((a) => a.achievementId === item.id)}
              />
            </article>
          ))}
        {historical.length > 20 && (
          <div className="form-actions">
            <button
              disabled={historyPage === 0}
              onClick={() => setHistoryPage(historyPage - 1)}
            >
              Previous history
            </button>
            <span>History page {historyPage + 1}</span>
            <button
              disabled={(historyPage + 1) * 20 >= historical.length}
              onClick={() => setHistoryPage(historyPage + 1)}
            >
              Next history
            </button>
          </div>
        )}
      </details>
      {manual && (
        <div role="group" aria-label="Confirm custom unlock">
          <p>
            This records a user-confirmed CUSTOM unlock, not an official
            achievement.
          </p>
          <button
            disabled={action.isPending}
            onClick={() => action.mutate('manual')}
          >
            Confirm custom unlock
          </button>
          <button onClick={() => setManual(null)}>Cancel</button>
        </div>
      )}
      {action.isPending && <p role="status">Evaluating or applying consent…</p>}
      {action.isError && (
        <p role="alert">
          {String(action.error)}. Check file availability, format and profile.
          Replaced files need fresh approval; no unlock was inferred.
        </p>
      )}
    </details>
  )
}
function LocalIcon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    trophy:
      'M8 3h8v7a4 4 0 0 1-8 0Z M8 5H4v3a4 4 0 0 0 4 4 M16 5h4v3a4 4 0 0 1-4 4 M12 14v6 M8 21h8',
    star: 'm12 3 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z',
    flag: 'M5 22V3h14l-3 4 3 4H5',
    check: 'm4 12 5 5L20 6',
  }
  return (
    <svg
      role="img"
      aria-label={`${name} icon`}
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
    >
      <path d={paths[name] ?? paths.check} />
    </svg>
  )
}
function UnlockExplanation({
  bindingId,
  achievementId,
  cached,
}: {
  bindingId: string
  achievementId: string
  cached?: LocalAudit
}) {
  const [open, setOpen] = useState(false)
  const query = useQuery({
    queryKey: ['local-achievements', 'explanation', bindingId, achievementId],
    queryFn: () => ipc.explanation(bindingId, achievementId),
    enabled: open && !cached,
    retry: false,
  })
  const evidence = cached ?? query.data
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Why did this unlock?</summary>
      {evidence ? (
        <>
          <p>{evidence.summary}</p>
          <p>
            Observed locally {new Date(evidence.observedAt).toLocaleString()} ·
            pack v{evidence.packVersion}, rule v{evidence.ruleVersion}
          </p>
        </>
      ) : query.isError ? (
        <p role="alert">
          Evidence could not be loaded.{' '}
          <button onClick={() => void query.refetch()}>
            Retry explanation
          </button>
        </p>
      ) : query.isPending ? (
        <p role="status">Loading evidence…</p>
      ) : (
        <p>No automatic evidence audit; check user corrections.</p>
      )}
    </details>
  )
}
function CustomEditor({
  gameId,
  refresh,
}: {
  gameId: string
  refresh: () => Promise<void>
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [icon, setIcon] = useState('trophy')
  const [automatic, setAutomatic] = useState(false)
  const [selector, setSelector] = useState('/count')
  const [target, setTarget] = useState('10')
  const action = useMutation({
    mutationFn: () => {
      const field = { observation: 'stats', selector }
      const condition: LocalRule['condition'] = {
        kind: 'compare',
        field,
        operator: 'at_least',
        value: Number(target),
      }
      return ipc.custom(
        gameId,
        name.trim(),
        description.trim(),
        icon,
        automatic
          ? [
              {
                id: 'stats',
                label: 'Custom stats JSON',
                reason: 'Evaluate the selected custom numeric condition',
                format: 'json',
                profileSelector: '/profile',
                maxAgeSeconds: 3600,
              },
              condition,
              { field, target: Number(target) },
            ]
          : null,
      )
    },
    onSuccess: async () => {
      setName('')
      setDescription('')
      await refresh()
    },
  })
  return (
    <details>
      <summary>Create a Custom achievement</summary>
      <form
        className="settings-form"
        onSubmit={(e) => {
          e.preventDefault()
          action.mutate()
        }}
      >
        <label>
          Name
          <input
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          Description
          <input
            required
            maxLength={1024}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <label>
          Icon
          <select value={icon} onChange={(e) => setIcon(e.target.value)}>
            {['trophy', 'star', 'flag', 'check'].map((i) => (
              <option key={i}>{i}</option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={automatic}
            onChange={(e) => setAutomatic(e.target.checked)}
          />
          Automatic JSON numeric threshold
        </label>
        {automatic && (
          <>
            <label>
              JSON pointer
              <input
                required
                maxLength={256}
                value={selector}
                onChange={(e) => setSelector(e.target.value)}
              />
            </label>
            <label>
              Target
              <input
                type="number"
                required
                min={1}
                max={1000000000000}
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              />
            </label>
            <p>
              The file must include &quot;profile&quot;: &quot;default&quot;.
              Exact file approval follows creation. No script execution.
            </p>
          </>
        )}
        <button disabled={action.isPending}>Create custom achievement</button>
        {action.isError && (
          <p role="alert">
            {String(action.error)}. Check the name, description and condition.
          </p>
        )}
      </form>
    </details>
  )
}
