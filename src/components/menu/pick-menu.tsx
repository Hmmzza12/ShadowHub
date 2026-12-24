import { Dropdown, type Option } from '@/features/details/properties-kit'
import { cn } from '@/lib/utils'
import '@/features/details/properties-dialog.css'
import './pick-menu.css'

/** A small choice in a toolbar (sort, year, style): the app's own list, never the one Windows draws. */
export function PickMenu({
  label,
  hideLabel = false,
  value,
  options,
  onChange,
  disabled,
  className,
}: {
  label: string
  /** The label is only read out, where the choice speaks for itself. */
  hideLabel?: boolean
  value: string
  options: Option[]
  onChange: (value: string) => void
  disabled?: boolean
  className?: string
}) {
  return (
    <span className={cn('sh-pick', className)}>
      {hideLabel ? null : <span aria-hidden="true">{label}</span>}
      <Dropdown
        label={label}
        value={value}
        options={options}
        onChange={onChange}
        disabled={disabled}
      />
    </span>
  )
}
