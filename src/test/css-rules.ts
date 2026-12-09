/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/** A stylesheet of the app, read as text (the tests run from the project root). */
export const readCss = (path: string) =>
  readFileSync(resolve(process.cwd(), path), 'utf8')

export interface CssRule {
  /** The selectors of the rule's list, whitespace made single. */
  selectors: string[]
  /** What is between the braces. */
  body: string
}

/** Splits a selector list at its top-level commas (not the ones inside `:is(a, b)` or `[a='b,c']`). */
function splitList(list: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quote = ''
  let start = 0
  for (let i = 0; i < list.length; i++) {
    const char = list[i]!
    if (quote) {
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'") quote = char
    else if (char === '(' || char === '[') depth++
    else if (char === ')' || char === ']') depth--
    else if (char === ',' && depth === 0) {
      parts.push(list.slice(start, i))
      start = i + 1
    }
  }
  parts.push(list.slice(start))
  return parts.map((part) => part.trim().replace(/\s+/g, ' ')).filter(Boolean)
}

/** Every style rule of a stylesheet, those inside `@media` and the like included, comments dropped. */
export function rulesOf(css: string): CssRule[] {
  const rules: CssRule[] = []
  const walk = (text: string) => {
    let from = 0
    while (from < text.length) {
      const open = text.indexOf('{', from)
      if (open === -1) break
      let depth = 1
      let close = open + 1
      while (close < text.length && depth > 0) {
        if (text[close] === '{') depth++
        else if (text[close] === '}') depth--
        close++
      }
      const prelude = text.slice(from, open).trim()
      const body = text.slice(open + 1, close - 1)
      if (prelude.startsWith('@')) walk(body)
      else rules.push({ selectors: splitList(prelude), body })
      from = close
    }
  }
  walk(css.replace(/\/\*[\s\S]*?\*\//g, ''))
  return rules
}

/**
 * What a stylesheet declares for one selector: the bodies of every rule whose selector list has it, one of
 * the comma-separated selectors written exactly as given (whitespace aside). Empty when no rule has it.
 */
export function declarationsOf(css: string, selector: string): string {
  return rulesOf(css)
    .filter((rule) => rule.selectors.includes(selector))
    .map((rule) => rule.body)
    .join('\n')
}

/** Like `declarationsOf`, but a missing rule is a failure of the test, not an empty answer. */
export function declarations(css: string, selector: string): string {
  const body = declarationsOf(css, selector)
  if (body === '') throw new Error(`no rule for ${selector}`)
  return body
}

/**
 * The value a list of declarations gives one property (the last one wins), whitespace made single, or
 * undefined when it does not set it. `background` does not find `background-color`.
 */
export function property(body: string, name: string): string | undefined {
  let value: string | undefined
  for (const match of body.matchAll(
    new RegExp(`(?:^|[\\s;])${name}\\s*:\\s*([^;]+);`, 'g'),
  ))
    value = match[1]!.trim().replace(/\s+/g, ' ')
  return value
}
