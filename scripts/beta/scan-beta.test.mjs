import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { found, localPaths, scanBeta } from './scan-beta.mjs'

describe('scan-beta', () => {
  it('names the forbidden words that occur', () => {
    expect(
      found('a Connect to local test service b', [
        'Connect to local test service',
        'x',
      ]),
    ).toEqual(['Connect to local test service'])
  })

  it('fails a page that carries the test service and passes a clean one', () => {
    const folder = mkdtempSync(join(tmpdir(), 'scan-beta-'))
    writeFileSync(join(folder, 'index.html'), '<html></html>')
    writeFileSync(
      join(folder, 'app.js'),
      'const a = "Connect to local test service"',
    )
    writeFileSync(join(folder, 'exe.bin'), 'MZ paddle.com 127.0.0.1:8787')
    const dirty = scanBeta({
      pageFolder: folder,
      exePath: join(folder, 'exe.bin'),
    })
    expect(dirty.page).toEqual({ 'app.js': ['Connect to local test service'] })
    expect(dirty.program).toEqual(['127.0.0.1:8787', 'paddle.com'])
    writeFileSync(join(folder, 'app.js'), 'const a = 1')
    expect(
      scanBeta({ pageFolder: folder, exePath: join(folder, 'exe.bin') }).page,
    ).toEqual({})
  })

  it('counts the folders of this PC, in both slashes and in wide text', () => {
    const folder = ['D:', 'work', 'app'].join(String.fromCharCode(92))
    const count = (text, kind) => localPaths(Buffer.from(text, kind), [folder])
    expect(count(`a ${folder} b D:/Work/app/src c`, 'latin1')).toBe(2)
    expect(count(`a ${folder} b`, 'utf16le')).toBe(1)
    expect(count('cargo/registry shadow-hub/src/lib.rs', 'latin1')).toBe(0)
  })
})
