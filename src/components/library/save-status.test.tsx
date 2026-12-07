import { render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { SaveStatus } from './save-status'

afterEach(() => Object.assign(globalThis, { __BETA__: false }))

describe('SaveStatus in the beta edition (B3)', () => {
  it('shows "Local only" in a full build', () => {
    const { container } = render(<SaveStatus status="local" store="Steam" />)
    expect(container).toHaveTextContent('Steam · Local only')
  })

  it('leaves "Local only" out in the beta, where Cloud is closed, and keeps the store', () => {
    Object.assign(globalThis, { __BETA__: true })
    const alone = render(<SaveStatus status="local" />)
    expect(alone.container).toBeEmptyDOMElement()
    const withStore = render(<SaveStatus status="local" store="Steam" />)
    expect(withStore.container).toHaveTextContent('Steam')
    expect(withStore.container).not.toHaveTextContent('Local only')
  })

  it('still says Backed up and Save conflict in the beta', () => {
    Object.assign(globalThis, { __BETA__: true })
    expect(
      render(<SaveStatus status="backed_up" />).container,
    ).toHaveTextContent('Backed up')
    expect(
      render(<SaveStatus status="conflict" />).container,
    ).toHaveTextContent('Save conflict')
  })
})
