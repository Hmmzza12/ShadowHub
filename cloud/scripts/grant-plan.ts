// Administrator tool for granted plans (account_grants). Grants exist only here or in SQL run by an
// administrator: no route of the Worker and nothing in the app can create, change or remove one.
//
//   node scripts/grant-plan.ts add  --account <id> --plan plus --days 90 --reason "beta tester" --config wrangler.sandbox.jsonc --local|--remote [--execute]
//   node scripts/grant-plan.ts end  --account <id> --config wrangler.sandbox.jsonc --local|--remote [--execute]
//   node scripts/grant-plan.ts list --account <id> --config wrangler.sandbox.jsonc --local|--remote
//
// `add` and `end` print the SQL and change nothing until --execute is given. An account is named by its ID only,
// never by an email address. Sandbox and development configs only, unless --production is passed on purpose.
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const DAY = 86_400_000
const ACCOUNT = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
// A reason is plain words: nothing that needs quoting and never an email address.
const REASON = /^[A-Za-z0-9 .,:;#()/_-]{1,200}$/

export interface GrantRequest {
  account: string
  plan: 'cloud' | 'plus'
  startsAt: number
  endsAt: number
  reason: string
}

export function validateGrant(request: GrantRequest, now: number): void {
  if (!ACCOUNT.test(request.account))
    throw new Error('--account must be an account ID (a UUID), never an email')
  if (request.plan !== 'cloud' && request.plan !== 'plus')
    throw new Error('--plan must be cloud or plus')
  if (!REASON.test(request.reason) || request.reason.includes('@'))
    throw new Error(
      '--reason must be plain words (letters, digits and . , : ; # ( ) / _ -), up to 200 characters, with no email address',
    )
  if (!Number.isSafeInteger(request.startsAt) || request.startsAt < 0)
    throw new Error('the start must be a valid time')
  if (
    !Number.isSafeInteger(request.endsAt) ||
    request.endsAt <= request.startsAt
  )
    throw new Error('the end must be after the start')
  if (request.endsAt <= now) throw new Error('the end is already in the past')
}

/** The one INSERT that adds a grant. Every value is validated, so no quoting is needed. */
export function grantSql(request: GrantRequest, now = Date.now()): string {
  validateGrant(request, now)
  return `INSERT INTO account_grants(account_id,plan,reason,starts_at,ends_at,created_at) VALUES('${request.account}','${request.plan}','${request.reason}',${request.startsAt},${request.endsAt},${now});`
}

/** Ends the grants that are in force now (the end becomes now; the row stays as the record). */
export function endSql(account: string, now = Date.now()): string {
  if (!ACCOUNT.test(account))
    throw new Error('--account must be an account ID (a UUID), never an email')
  return `UPDATE account_grants SET ends_at=${now} WHERE account_id='${account}' AND starts_at<=${now} AND ends_at>${now};`
}

export function listSql(account: string): string {
  if (!ACCOUNT.test(account))
    throw new Error('--account must be an account ID (a UUID), never an email')
  return `SELECT plan,reason,datetime(starts_at/1000,'unixepoch') AS starts,datetime(ends_at/1000,'unixepoch') AS ends FROM account_grants WHERE account_id='${account}' ORDER BY ends_at;`
}

function options(argv: string[]): Map<string, string> {
  const found = new Map<string, string>()
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i]
    if (!key.startsWith('--')) throw new Error(`Unexpected argument ${key}`)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) found.set(key, '')
    else {
      found.set(key, next)
      i++
    }
  }
  return found
}

function time(value: string, name: string): number {
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) throw new Error(`${name} is not a date`)
  return parsed
}

function main(argv: string[]): void {
  const [command, ...rest] = argv
  const given = options(rest)
  const account = given.get('--account') ?? ''
  const now = Date.now()
  let sql: string
  if (command === 'add') {
    const startsAt = given.has('--from')
      ? time(given.get('--from') as string, '--from')
      : now
    const endsAt = given.has('--until')
      ? time(given.get('--until') as string, '--until')
      : startsAt + Number(given.get('--days')) * DAY
    sql = grantSql(
      {
        account,
        plan: given.get('--plan') as 'cloud' | 'plus',
        startsAt,
        endsAt,
        reason: given.get('--reason') ?? '',
      },
      now,
    )
  } else if (command === 'end') sql = endSql(account, now)
  else if (command === 'list') sql = listSql(account)
  else throw new Error('Use add, end or list (see the top of this file)')

  const config = given.get('--config') ?? ''
  if (!config) throw new Error('--config <wrangler config> is required')
  if (!/sandbox|dev/i.test(config) && !given.has('--production'))
    throw new Error(
      'Only sandbox or development configs are accepted (pass --production to override on purpose)',
    )
  if (!given.has('--local') && !given.has('--remote'))
    throw new Error('Choose --local or --remote')
  if (command !== 'list' && !given.has('--execute')) {
    console.log(
      `${sql}\n(Dry run: nothing was changed. Add --execute to run it.)`,
    )
    return
  }
  const wrangler = resolve(
    fileURLToPath(new URL('../', import.meta.url)),
    'node_modules/wrangler/bin/wrangler.js',
  )
  const run = spawnSync(
    process.execPath,
    [
      wrangler,
      'd1',
      'execute',
      'DB',
      '--config',
      config,
      given.has('--remote') ? '--remote' : '--local',
      '--command',
      sql,
    ],
    { stdio: 'inherit' },
  )
  if (run.status !== 0) process.exitCode = run.status ?? 1
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
