import { banners } from '@/features/feedback/banners'

/** An Undo that failed. A problem is never a toast: it stays as a banner until dismissed. */
export function undoFailed(banner: string, title: string, detail: string) {
  banners.show({
    id: banner,
    kind: 'problem',
    title,
    detail,
    actions: [{ label: 'Dismiss', run: () => banners.clear(banner) }],
  })
}
