import { useState } from 'react'
import type { AchievementItem } from '@/lib/achievement-ipc'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  localAchievementIpc as ipc,
  type Binding,
  type LocalPack,
  type LocalAudit,
} from '@/lib/local-achievement-ipc'
import { Button } from '@/components/feedback/button'
import { PackageFile } from '@/features/settings/package-file'
import {
  ConsentRow,
  RowActions,
  SettingRow,
  SettingsSection,
} from '@/features/settings/settings-controls'
import '@/features/settings/settings-tools.css'

/**
 * Achievement rule packs: install from a file, the packs, and their games. Not in the Settings menu until a pack
 * can be connected to a game; installed packs and their data stay.
 */
export function LocalAchievements() {
  const client = useQueryClient()
  const [removing, setRemoving] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const view = useQuery({
    queryKey: ['local-achievements', null],
    queryFn: () => ipc.view(null),
    retry: false,
  })
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ['local-achievements'] })
    await client.invalidateQueries({ queryKey: ['achievements'] })
    await client.invalidateQueries({ queryKey: ['library'] })
  }
  const action = useMutation({
    mutationFn: async (operation: { remove: string } | 'update') => {
      if (operation === 'update') {
        const path = await ipc.pickPack()
        if (!path) return ''
        await ipc.install(path, true)
        return 'Updated. The files it was allowed to read have to be approved again; unlocks are kept.'
      }
      await ipc.remove(operation.remove)
      return 'Removed. Unlocks it gave you are kept.'
    },
    onSuccess: async (message) => {
      setNotice(message)
      setRemoving(null)
      await refresh()
    },
  })
  const packs = view.data?.packs ?? []
  return (
    <>
      <p className="sh-set-note">
        A pack is a list of rules that read a game’s own files. What it unlocks
        is marked LOCAL or CUSTOM and is never an official unlock.
      </p>
      <SettingsSection title="Install" plain>
        <PackageFile
          extension=".shadowpack"
          help="Up to 512 KB. Rules only, no programs. A pack reads nothing until you approve the exact files."
          pick={ipc.pickPack}
          install={(path) => ipc.install(path, false)}
          onInstalled={() => {
            setNotice('Installed.')
            void refresh()
          }}
        />
        {notice ? (
          <p className="sh-set-note" role="status">
            {notice}
          </p>
        ) : null}
        {action.isError ? (
          <p className="sh-set-error" role="alert">
            {String(action.error)}. Check the pack and try again.
          </p>
        ) : null}
      </SettingsSection>
      <SettingsSection
        title={packs.length ? `Installed · ${packs.length}` : 'Installed'}
      >
        {view.isPending ? (
          <SettingRow title="Loading packs…" />
        ) : view.isError ? (
          <SettingRow
            title={<span role="alert">The rule packs could not be read</span>}
            description="Your library and its achievements still work."
          >
            <Button onClick={() => void view.refetch()}>Retry</Button>
          </SettingRow>
        ) : packs.length === 0 ? (
          <SettingRow
            title="No rule packs yet"
            description="Installed packs show here with Update and Remove."
          />
        ) : (
          packs.map(({ pack, removed }) => (
            <SettingRow
              key={pack.id}
              title={pack.name}
              description={
                <>
                  {removed
                    ? 'Removed · unlocks kept'
                    : `Version ${pack.version} by ${pack.author}`}{' '}
                  · {pack.rules.length}{' '}
                  {pack.rules.length === 1 ? 'rule' : 'rules'}
                  <span className="sh-ext__meta">
                    For{' '}
                    {pack.compatibleGames
                      .map((c) => `${c.sourceInstanceId} / ${c.externalId}`)
                      .join(', ')}
                  </span>
                </>
              }
              extra={
                removing === pack.id ? (
                  <div
                    className="sh-set-form"
                    role="group"
                    aria-label="Confirm pack removal"
                  >
                    <p className="sh-set-note">
                      Remove {pack.name}? It can’t read any file any more.
                      Unlocks it gave you are kept.
                    </p>
                    <div className="sh-set-form__foot">
                      <Button
                        variant="danger"
                        disabled={action.isPending}
                        onClick={() => action.mutate({ remove: pack.id })}
                      >
                        Remove it
                      </Button>
                      <Button variant="ghost" onClick={() => setRemoving(null)}>
                        Keep it
                      </Button>
                    </div>
                  </div>
                ) : undefined
              }
            >
              {removed ? null : (
                <RowActions>
                  <Button
                    disabled={action.isPending}
                    onClick={() => action.mutate('update')}
                  >
                    Update…
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={action.isPending}
                    onClick={() => setRemoving(pack.id)}
                  >
                    Remove…
                  </Button>
                </RowActions>
              )}
            </SettingRow>
          ))
        )}
      </SettingsSection>
      {view.data?.bindings.length ? (
        <SettingsSection title="Games using a pack" plain>
          <div className="settings-tools sh-pack-games">
            {view.data.bindings.map((b) => {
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
                  Invalid pack for profile {b.profile}; cached achievements
                  remain available.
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
          </div>
        </SettingsSection>
      ) : null}
    </>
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
            <label className="sh-field" key={o.id}>
              <span className="sh-set-select__label">
                {o.label} · {o.format}
              </span>
              <span>{o.reason}</span>
              <input
                className="sh-input"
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
          <ConsentRow
            label="I approve only these exact files for this game, pack and profile."
            checked={confirmed}
            onChange={setConfirmed}
          />
          <div className="form-actions">
            <Button
              disabled={
                !confirmed ||
                pack.observations.some((o) => !paths[o.id]?.trim())
              }
              onClick={() => action.mutate('approve')}
            >
              Approve files and enable
            </Button>
            <Button onClick={() => action.mutate('revoke')}>
              Disable and revoke files
            </Button>
            <Button
              disabled={!b.enabled}
              onClick={() => action.mutate('refresh')}
            >
              Evaluate local rules
            </Button>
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
                <Button onClick={() => setManual(r.id)}>
                  Unlock custom achievement
                </Button>
              )}
            </article>
          )
        })}
        <div className="form-actions">
          <Button disabled={page === 0} onClick={() => setPage(page - 1)}>
            Previous rules
          </Button>
          <span>Page {page + 1}</span>
          <Button
            disabled={(page + 1) * 20 >= pack.rules.length}
            onClick={() => setPage(page + 1)}
          >
            Next rules
          </Button>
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
            <Button
              disabled={historyPage === 0}
              onClick={() => setHistoryPage(historyPage - 1)}
            >
              Previous history
            </Button>
            <span>History page {historyPage + 1}</span>
            <Button
              disabled={(historyPage + 1) * 20 >= historical.length}
              onClick={() => setHistoryPage(historyPage + 1)}
            >
              Next history
            </Button>
          </div>
        )}
      </details>
      {manual && (
        <div role="group" aria-label="Confirm custom unlock">
          <p>
            This records a user-confirmed CUSTOM unlock, not an official
            achievement.
          </p>
          <Button
            disabled={action.isPending}
            onClick={() => action.mutate('manual')}
          >
            Confirm custom unlock
          </Button>
          <Button onClick={() => setManual(null)}>Cancel</Button>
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
          <Button onClick={() => void query.refetch()}>
            Retry explanation
          </Button>
        </p>
      ) : query.isPending ? (
        <p role="status">Loading evidence…</p>
      ) : (
        <p>No automatic evidence audit; check user corrections.</p>
      )}
    </details>
  )
}
