import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import {
  metadataError,
  metadataIpc,
  type GameDetails,
} from '@/lib/metadata-ipc'

const fields = [
  'title',
  'summary',
  'release_date',
  'genres',
  'developers',
  'publishers',
  'franchises',
  'completion_times',
  'controller',
  'languages',
  'requirements',
]
const capabilities = [
  'xinput',
  'dualshock4',
  'dualsense',
  'nintendo',
  'directInput',
  'prompts',
  'adaptiveTriggers',
  'haptics',
  'gyro',
]
const requirementFields = [
  'os',
  'cpu',
  'gpu',
  'ram',
  'storage',
  'directX',
  'notes',
  'originalText',
]
const label = (s: string) =>
  s
    .replaceAll('_', ' ')
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, (c) => c.toUpperCase())
function correctionValue(field: string, draft: Record<string, string>): string {
  const list = (s = '') =>
    s
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  let value: unknown
  if (field === 'title') return draft.value ?? ''
  if (field === 'summary') value = draft.value ?? ''
  else if (field === 'release_date') {
    const date = Date.parse(draft.value ?? '')
    if (!Number.isFinite(date)) throw new Error('Enter a valid release date.')
    value = Math.floor(date / 1000)
  } else if (
    ['genres', 'developers', 'publishers', 'franchises'].includes(field)
  )
    value = list(draft.value)
  else if (field === 'completion_times') {
    const minutes = (key: string) => {
      if (!draft[key]) return null
      const n = Number(draft[key])
      if (!Number.isInteger(n) || n <= 0 || n > 6_000_000)
        throw new Error('Completion times must be positive whole minutes.')
      return n
    }
    if (!draft.source?.trim())
      throw new Error('Enter the completion-time source.')
    value = {
      mainMinutes: minutes('mainMinutes'),
      extrasMinutes: minutes('extrasMinutes'),
      completionistMinutes: minutes('completionistMinutes'),
      source: draft.source,
      observedAt: Date.now(),
    }
  } else if (field === 'controller')
    value = {
      level: draft.level || 'unknown',
      ...Object.fromEntries(
        capabilities.map((k) => [
          k,
          draft[k] === 'yes' ? true : draft[k] === 'no' ? false : null,
        ]),
      ),
    }
  else if (field === 'languages')
    value = Object.fromEntries(
      ['interface', 'subtitles', 'audio'].map((k) => [k, list(draft[k])]),
    )
  else if (field === 'requirements')
    value = Object.fromEntries(
      ['minimum', 'recommended'].map((level) => [
        level,
        requirementFields.some((k) => draft[`${level}.${k}`]?.trim())
          ? Object.fromEntries(
              requirementFields.map((k) => [
                k,
                draft[`${level}.${k}`]?.trim() ||
                  (k === 'originalText' ? '' : null),
              ]),
            )
          : null,
      ]),
    )
  else throw new Error('Unknown correction field.')
  return JSON.stringify(value)
}
function initial(details: GameDetails, field: string): Record<string, string> {
  if (field === 'title') return { value: details.title }
  const raw = details.fields.find((f) => f.fieldName === field)?.valueJson
  if (!raw) return {}
  const value: unknown = JSON.parse(raw)
  if (field === 'release_date' && typeof value === 'number')
    return { value: new Date(value * 1000).toISOString().slice(0, 10) }
  if (typeof value === 'string') return { value }
  if (Array.isArray(value)) return { value: value.join(', ') }
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).flatMap(([k, v]) =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? Object.entries(v).map(([child, item]) => [
              `${k}.${child}`,
              item == null ? '' : String(item),
            ])
          : [
              [
                k,
                Array.isArray(v)
                  ? v.join(', ')
                  : typeof v === 'boolean'
                    ? v
                      ? 'yes'
                      : 'no'
                    : v == null
                      ? ''
                      : String(v),
              ],
            ],
      ),
    )
  return {}
}
export function MetadataEditor({
  details,
  onSaved,
}: {
  details: GameDetails
  onSaved: () => Promise<void>
}) {
  const [field, setField] = useState('summary')
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    initial(details, 'summary'),
  )
  const [clear, setClear] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [validation, setValidation] = useState('')
  const lookup = useMutation({ mutationFn: metadataIpc.lookup })
  const save = useMutation({
    mutationFn: () =>
      metadataIpc.correct(
        details.gameId,
        field,
        clear ? null : correctionValue(field, draft),
        details.revision,
      ),
    onSuccess: async () => {
      setConfirm(false)
      await onSaved()
    },
  })
  const change = (key: string, value: string) => {
    setConfirm(false)
    setDraft((d) => ({ ...d, [key]: value }))
    setValidation('')
  }
  const input = (key: string, title = label(key), type = 'text') => (
    <label key={key}>
      {title}
      <input
        type={type}
        min={type === 'number' ? 1 : undefined}
        step={type === 'number' ? 1 : undefined}
        maxLength={type === 'number' ? undefined : 4096}
        value={draft[key] ?? ''}
        onChange={(e) => change(key, e.target.value)}
      />
    </label>
  )
  return (
    <details>
      <summary>Edit metadata / add missing details</summary>
      <p>
        Your values and explicit clears are protected from provider refresh.
        Prior values are retained in correction history.
      </p>
      <form
        className="metadata-editor"
        onSubmit={(e) => {
          e.preventDefault()
          try {
            if (!clear) correctionValue(field, draft)
            setValidation('')
            setConfirm(true)
          } catch (error) {
            setValidation(
              error instanceof Error
                ? error.message
                : 'Check the entered values.',
            )
          }
        }}
      >
        <label>
          Field
          <select
            value={field}
            disabled={save.isPending}
            onChange={(e) => {
              setField(e.target.value)
              setDraft(initial(details, e.target.value))
              setConfirm(false)
              setClear(false)
              setValidation('')
              save.reset()
            }}
          >
            {fields.map((f) => (
              <option key={f} value={f}>
                {label(f)}
              </option>
            ))}
          </select>
        </label>
        {field !== 'title' && (
          <label>
            <input
              type="checkbox"
              checked={clear}
              onChange={(e) => {
                setClear(e.target.checked)
                setConfirm(false)
              }}
            />{' '}
            Explicitly clear this field (protected from refresh)
          </label>
        )}
        <fieldset disabled={clear || save.isPending}>
          {[
            'title',
            'genres',
            'developers',
            'publishers',
            'franchises',
          ].includes(field) &&
            input(
              'value',
              field === 'title' ? 'Title' : 'Values, separated by commas',
            )}
          {field === 'summary' && (
            <label>
              Overview
              <textarea
                rows={5}
                maxLength={16384}
                value={draft.value ?? ''}
                onChange={(e) => change('value', e.target.value)}
              />
            </label>
          )}
          {field === 'release_date' && input('value', 'Release date', 'date')}
          {field === 'completion_times' && (
            <>
              <p>
                No supported public HLTB API has been verified. Enter estimates
                manually with their source; this does not change tracked
                playtime.
              </p>
              <button type="button" onClick={() => lookup.mutate()}>
                Look up on HowLongToBeat (opens browser)
              </button>
              {lookup.isError && (
                <p role="alert">{metadataError(lookup.error)}</p>
              )}
              {input('mainMinutes', 'Main story (minutes)', 'number')}
              {input('extrasMinutes', 'Main + extras (minutes)', 'number')}
              {input(
                'completionistMinutes',
                'Completionist (minutes)',
                'number',
              )}
              {input('source', 'Source / reference')}
            </>
          )}
          {field === 'controller' && (
            <>
              <label>
                Support level
                <select
                  value={draft.level ?? 'unknown'}
                  onChange={(e) => change('level', e.target.value)}
                >
                  {['unknown', 'none', 'partial', 'full'].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
              <p>
                Set capabilities only when verified. Unknown is distinct from
                No.
              </p>
              {capabilities.map((k) => (
                <label key={k}>
                  {label(k)}
                  <select
                    value={draft[k] ?? ''}
                    onChange={(e) => change(k, e.target.value)}
                  >
                    <option value="">Unknown</option>
                    <option value="yes">Yes</option>
                    <option value="no">No</option>
                  </select>
                </label>
              ))}
            </>
          )}
          {field === 'languages' && (
            <>
              <p>
                Language codes separated by commas, e.g. en-US, ja-JP. Empty
                means not reported.
              </p>
              {['interface', 'subtitles', 'audio'].map((k) => input(k))}
            </>
          )}
          {field === 'requirements' &&
            ['minimum', 'recommended'].map((level) => (
              <fieldset key={level}>
                <legend>{label(level)}</legend>
                {requirementFields.map((k) => input(`${level}.${k}`, label(k)))}
              </fieldset>
            ))}
        </fieldset>
        <button disabled={save.isPending}>Review correction</button>
        {confirm && (
          <div className="confirmation">
            <p>
              {clear ? 'Clear' : 'Save your correction to'} {label(field)}? This
              replaces the displayed value, not its history.
            </p>
            <button
              type="button"
              disabled={save.isPending}
              onClick={() => save.mutate()}
            >
              Confirm correction
            </button>
            <button
              type="button"
              disabled={save.isPending}
              onClick={() => setConfirm(false)}
            >
              Cancel
            </button>
          </div>
        )}
        {(validation || save.isError) && (
          <p role="alert">{validation || metadataError(save.error)}</p>
        )}
        {save.isSuccess && <p role="status">Correction saved.</p>}
      </form>
    </details>
  )
}
