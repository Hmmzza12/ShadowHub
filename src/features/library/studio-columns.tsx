/** Studio's track list (ST1): the column titles above the rows (same grid as `.sh-row--studio`). */
export function StudioColumns() {
  return (
    <div className="sh-columns" aria-hidden="true">
      <span>#</span>
      <span />
      <span>TITLE</span>
      <span>STORE</span>
      <span>PLAYED</span>
      <span>LAST PLAYED</span>
      <span>SAVES</span>
    </div>
  )
}
