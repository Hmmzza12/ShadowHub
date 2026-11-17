// Runs a command and stops it, with its whole process tree, if it takes longer than the limit,
// so a hung test run fails in minutes with a clear message instead of running for an hour.
// node scripts/run-with-timeout.mjs <seconds> <command> [args...]
import { spawn, spawnSync } from 'node:child_process'

const [limitText, command, ...args] = process.argv.slice(2)
const limit = Number(limitText)
if (!Number.isFinite(limit) || limit <= 0 || !command) {
  console.error(
    'usage: node scripts/run-with-timeout.mjs <seconds> <command> [args...]',
  )
  process.exit(2)
}

const child = spawn(command, args, { stdio: 'inherit', shell: true })
const timer = setTimeout(() => {
  console.error(
    `\n${command} ${args.join(' ')} did not finish in ${limit} s; stopping it. ` +
      'A test or its teardown is probably waiting forever (an open handle, a timer or a promise that never settles).',
  )
  if (process.platform === 'win32')
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
    })
  else child.kill('SIGKILL')
  process.exit(124)
}, limit * 1000)

child.on('exit', (code, signal) => {
  clearTimeout(timer)
  process.exit(code ?? (signal ? 1 : 0))
})
