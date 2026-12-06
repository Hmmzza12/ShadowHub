import { metadataIpc } from '@/lib/metadata-ipc'
import { durationText, hoursText, type StatsView } from '@/lib/stats-ipc'
import { MONTH_NAMES } from './stats-data'

export interface Card {
  id: string
  eyebrow: string
  title: string
  big?: string
  lines: string[]
  covers?: string[]
}

/** The six story cards, made only from what this PC recorded. A card with nothing to say is left out. */
export function makeCards(view: StatsView): Card[] {
  const peak = [...view.buckets].sort((a, b) => b.ms - a.ms)[0]
  const top = view.mostPlayed[0]
  const eyebrow = `SHADOW HUB · ${view.year}`
  const cards: Card[] = [
    {
      id: 'total',
      eyebrow,
      title: 'Your year\nin games',
      big: hoursText(view.playedMs),
      lines: [
        `across ${view.gamesPlayed} ${view.gamesPlayed === 1 ? 'game' : 'games'} and ${view.stores} ${view.stores === 1 ? 'store' : 'stores'}`,
      ],
      covers: view.mostPlayed
        .slice(0, 3)
        .map((game) => game.coverId)
        .filter((id): id is string => !!id),
    },
  ]
  if (top)
    cards.push({
      id: 'top',
      eyebrow,
      title: 'Game of\nyour year',
      big: top.title,
      lines: [
        `${hoursText(top.ms)} played.`,
        ...(peak
          ? [`Most loyal month: ${MONTH_NAMES[peak.key - 1] ?? peak.key}.`]
          : []),
      ],
      covers: top.coverId ? [top.coverId] : [],
    })
  if (view.completed > 0)
    cards.push({
      id: 'finished',
      eyebrow,
      title: 'Finished',
      big: `${view.completed} ${view.completed === 1 ? 'game' : 'games'}`,
      lines:
        view.completedPrevious !== null &&
        view.completedPrevious !== view.completed
          ? [
              view.completed > view.completedPrevious
                ? `${view.completed - view.completedPrevious} more than ${view.year - 1}.`
                : `${view.completedPrevious - view.completed} fewer than ${view.year - 1}.`,
            ]
          : ['Status set to Completed.'],
    })
  if (view.longest)
    cards.push({
      id: 'longest',
      eyebrow,
      title: 'Longest\nsession',
      big: durationText(view.longest.ms),
      lines: [
        `${view.longest.title}, ${new Date(view.longest.startedAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}.`,
      ],
    })
  if (view.firstTime > 0)
    cards.push({
      id: 'new',
      eyebrow,
      title: 'New to you',
      big: String(view.firstTime),
      lines: [
        `${view.firstTime === 1 ? 'game' : 'games'} you played for the first time.`,
      ],
    })
  if (view.byStore.length)
    cards.push({
      id: 'stores',
      eyebrow,
      title: 'Where you played',
      lines: view.byStore
        .slice(0, 4)
        .map(
          (store) =>
            `${store.label}: ${Math.round((store.ms / view.playedMs) * 100)}%`,
        ),
    })
  return cards
}

const WIDTH = 1080
const HEIGHT = 1920

function token(name: string, fallback: string) {
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim()
  return value || fallback
}

async function coverBitmap(id: string) {
  try {
    const bytes = await metadataIpc.image(id)
    return await createImageBitmap(new Blob([bytes]))
  } catch {
    return null
  }
}

/** The card as a picture, drawn here from the theme's own colours. Nothing is uploaded. */
export async function drawCard(card: Card): Promise<Blob | null> {
  const canvas = document.createElement('canvas')
  canvas.width = WIDTH
  canvas.height = HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  const background = token('--sh-background', '#0b0c10')
  const raise = token('--sh-raise', '#16181d')
  const text = token('--sh-foreground', '#ffffff')
  const soft = token('--sh-text-2', '#b8b9c0')
  const accent = token('--sh-accent-text', '#9be564')
  const gradient = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT)
  gradient.addColorStop(0, raise)
  gradient.addColorStop(1, background)
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, WIDTH, HEIGHT)
  const family = token(
    '--sh-font-display',
    'Segoe UI Variable, Segoe UI, sans-serif',
  )
  ctx.textBaseline = 'top'
  ctx.fillStyle = accent
  ctx.font = `600 36px ${family}`
  ctx.fillText(card.eyebrow, 90, 140)
  ctx.fillStyle = text
  ctx.font = `700 110px ${family}`
  let y = 230
  for (const line of card.title.split('\n')) {
    ctx.fillText(line, 90, y)
    y += 128
  }
  if (card.big) {
    ctx.fillStyle = accent
    ctx.font = `800 ${card.big.length > 10 ? 96 : 190}px ${family}`
    ctx.fillText(card.big, 90, y + 40, WIDTH - 180)
    y += card.big.length > 10 ? 190 : 290
  }
  ctx.fillStyle = soft
  ctx.font = `500 46px ${family}`
  for (const line of card.lines) {
    ctx.fillText(line, 90, y, WIDTH - 180)
    y += 72
  }
  const covers = (
    await Promise.all((card.covers ?? []).map((id) => coverBitmap(id)))
  ).filter((bitmap): bitmap is ImageBitmap => !!bitmap)
  covers.forEach((bitmap, index) => {
    const width = 270
    const height = 405
    ctx.drawImage(bitmap, 90 + index * (width + 30), y + 40, width, height)
  })
  ctx.fillStyle = soft
  ctx.font = `500 30px ${family}`
  ctx.fillText('Made on this PC with SHADOW HUB', 90, HEIGHT - 120)
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
}
