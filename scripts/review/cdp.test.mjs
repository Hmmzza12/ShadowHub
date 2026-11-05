import { describe, expect, it } from 'vitest'
import { invokeExpression } from './cdp.mjs'

describe('review CDP helper', () => {
  it('passes Windows paths to the app unchanged', () => {
    const path =
      'E:\\Code\\Sample App\\test-results\\review-1\\synthetic-saves\\game-1'
    const calls = []
    const window = {
      __TAURI_INTERNALS__: {
        invoke: (command, args) => calls.push([command, args]),
      },
    }
    // Evaluate the expression the way the page would.
    new Function(
      'window',
      invokeExpression('save_profile_create', { roots: [{ path }] }),
    )(window)
    expect(calls).toEqual([['save_profile_create', { roots: [{ path }] }]])
    // No tab from "\t" and no lost backslashes.
    expect(calls[0][1].roots[0].path).not.toMatch(/\t/)
    expect(calls[0][1].roots[0].path.split('\\')).toHaveLength(7)
  })
})
