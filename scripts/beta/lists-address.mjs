// The one place where a beta gets its achievement-list server: --lists <address>, or --lists none.
// Moving to an own domain later means building the next version with that address. Copies already installed keep
// asking the old one, so the old address has to stay on.

/** The address to build in ('' for none). Throws when it is missing or is not a public https server. */
export function listsAddress(argv) {
  const at = argv.indexOf('--lists')
  const given = at < 0 ? '' : (argv[at + 1] ?? '')
  if (given === 'none') return ''
  let url
  try {
    url = new URL(given)
  } catch {
    throw new Error(
      'Name the achievement-list server: --lists https://… (or --lists none).',
    )
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    !url.hostname.includes('.') ||
    /^[\d.]+$|\[|sandbox|\.(?:local|localhost|test|invalid|example)$/i.test(
      url.hostname,
    )
  )
    throw new Error(
      'The achievement-list address must be a public https server without a path, and not the sandbox.',
    )
  return url.origin
}
