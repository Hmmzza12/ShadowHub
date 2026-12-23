/**
 * Some publishers give Steam the name of the video file as the trailer's name ("07【RE4】_GELaunchPV_US_FullHD_ESRB.mp4").
 * Such a name says nothing to a person: it becomes "Trailer 1", "Trailer 2", by its place in the list. Names written
 * for people stay as they are, also with something in round brackets ("Launch Trailer (EN-US)").
 */
const FILE_LIKE = [
  /_/,
  /[[\]【】〔〕{}]/,
  /\.(mp4|m4v|webm|mov|mkv|avi|wmv|mpe?g)\b/i,
  /\b(full\s?hd|uhd|1080p?|2160p?|720p|prores|h\.?26[45])\b/i,
  /\b(ESRB|PEGI|USK|CERO)\b/,
  // A run of digits, or one word of letters and digits, is a code. "Trailer2" is not.
  /\d{5,}/,
  /^(?!(?:[a-z]+)?trailer-?\d+$)(?=\S*\d)(?=\S*[a-z])\S{8,}$/i,
]

export function trailerName(name: string, place: number) {
  const own = name.trim()
  return !own || FILE_LIKE.some((sign) => sign.test(own))
    ? `Trailer ${place + 1}`
    : own
}
