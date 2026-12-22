/** Why a picture asked for by address did not come: the codes of `Fail` in infrastructure/artwork.rs. */
const codeOf = (error: unknown) =>
  typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : ''

export const TOO_LONG = 'picture_timeout'

/** The server says there is no such picture. Every other failure is about this moment, not the picture. */
export const isMissing = (error: unknown) => codeOf(error) === 'picture_missing'

export const isTimeout = (error: unknown) => codeOf(error) === TOO_LONG

/** There is no connection to ask over. */
export const isOffline = (error: unknown) =>
  ['picture_offline', 'picture_unreachable'].includes(codeOf(error))
