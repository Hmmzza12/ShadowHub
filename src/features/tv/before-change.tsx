import { Component } from 'react'

/**
 * Calls `read` just before the page is changed because `value` changed: the last moment in which the screen is still
 * as it was. (Hooks have no such moment.)
 */
export class BeforeChange extends Component<{
  value: string
  read: () => void
}> {
  override getSnapshotBeforeUpdate(before: { value: string }) {
    if (before.value !== this.props.value) this.props.read()
    return null
  }
  override componentDidUpdate() {}
  override render() {
    return null
  }
}
