import { expect, it } from 'vitest'
import { listsAddress } from './lists-address.mjs'

it('takes one public https server, or none on purpose', () => {
  expect(listsAddress(['--lists', 'https://lists.name.workers.dev/'])).toBe(
    'https://lists.name.workers.dev',
  )
  expect(
    listsAddress(['--out', 'x', '--lists', 'https://lists.example.com']),
  ).toBe('https://lists.example.com')
  expect(listsAddress(['--lists', 'none'])).toBe('')
})

it('refuses a build that forgot it, the sandbox and anything unusual', () => {
  for (const argv of [
    [],
    ['--lists'],
    ['--lists', '--out'],
    ['--lists', 'http://lists.example.com'],
    ['--lists', 'https://my-sandbox.name.workers.dev'],
    ['--lists', 'https://user:pass@lists.example.com'],
    ['--lists', 'https://lists.example.com/v1'],
    ['--lists', 'https://lists.example.com:8443'],
    ['--lists', 'https://127.0.0.1'],
    ['--lists', 'https://localhost'],
  ])
    expect(() => listsAddress(argv), argv.join(' ')).toThrow()
})
