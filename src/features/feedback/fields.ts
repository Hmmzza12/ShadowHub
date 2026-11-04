import { useCallback, useId, useRef, useState } from 'react'

/**
 * Inline field errors (Batch B): an error appears under its field, in plain words, after the user
 * leaves the field, never while typing. On submit every field is checked and the first invalid
 * one gets focus. The field is marked `aria-invalid` and linked to its message.
 */

export type Validator = (value: string) => string | null

export interface FieldState {
  /** Spread on the input. */
  inputProps: {
    id: string
    name: string
    value: string
    'aria-invalid': true | undefined
    'aria-describedby': string | undefined
    onChange: (event: { currentTarget: { value: string } }) => void
    onBlur: () => void
    ref: (element: HTMLInputElement | null) => void
  }
  messageId: string
  error: string | null
  value: string
  setValue: (value: string) => void
}

export function useFormFields<Name extends string>(
  config: Record<Name, { initial?: string; validate?: Validator }>,
) {
  const names = Object.keys(config) as Name[]
  const baseId = useId()
  const [values, setValues] = useState(
    () =>
      Object.fromEntries(
        names.map((name) => [name, config[name].initial ?? '']),
      ) as Record<Name, string>,
  )
  const [errors, setErrors] = useState<Partial<Record<Name, string>>>({})
  const elements = useRef(new Map<Name, HTMLInputElement>())

  const check = useCallback(
    (name: Name, value: string) => config[name].validate?.(value) ?? null,
    [config],
  )

  const field = (name: Name): FieldState => {
    const id = `${baseId}-${name}`
    const messageId = `${id}-message`
    const error = errors[name] ?? null
    return {
      inputProps: {
        id,
        name,
        value: values[name],
        'aria-invalid': error ? true : undefined,
        'aria-describedby': error ? messageId : undefined,
        onChange: (event) => {
          const value = event.currentTarget.value
          setValues((current) => ({ ...current, [name]: value }))
        },
        onBlur: () =>
          setErrors((current) => ({
            ...current,
            [name]: check(name, values[name]) ?? undefined,
          })),
        ref: (element) => {
          if (element) elements.current.set(name, element)
          else elements.current.delete(name)
        },
      },
      messageId,
      error,
      value: values[name],
      setValue: (value) =>
        setValues((current) => ({ ...current, [name]: value })),
    }
  }

  /** Checks every field; focuses the first invalid one. Returns true when all are valid. */
  const validateAll = () => {
    const next: Partial<Record<Name, string>> = {}
    for (const name of names) {
      const error = check(name, values[name])
      if (error) next[name] = error
    }
    setErrors(next)
    const first = names.find((name) => next[name])
    if (first) elements.current.get(first)?.focus()
    return first === undefined
  }

  return { field, validateAll, values }
}
