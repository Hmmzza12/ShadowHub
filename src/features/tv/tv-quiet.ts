import { useEffect } from 'react'

/**
 * Shadow Mode has no hover tips and no right-click menus (design 10): a pad cannot hover or right-click, and the
 * desktop parts used in it must not bring them. A `title` becomes the element's accessible name (when it has none)
 * and is taken off, so the browser never draws its tip; the right-click menu is not opened.
 */
export function useNoTipsOrContextMenu() {
  useEffect(() => {
    const strip = (root: ParentNode) => {
      root.querySelectorAll<HTMLElement>('[title]').forEach((element) => {
        const title = element.getAttribute('title')
        if (
          title &&
          !element.hasAttribute('aria-label') &&
          !element.textContent?.trim()
        )
          element.setAttribute('aria-label', title)
        element.removeAttribute('title')
      })
    }
    const shell = () => document.querySelector('.tv-shell')
    const root = shell()
    if (root) strip(root)
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'attributes') {
          const target = record.target as HTMLElement
          if (target.closest?.('.tv-shell')) strip(target.parentNode ?? target)
        } else
          record.addedNodes.forEach((node) => {
            if (node instanceof HTMLElement && node.closest('.tv-shell')) {
              if (node.hasAttribute('title')) node.removeAttribute('title')
              strip(node)
            }
          })
      }
    })
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['title'],
    })
    const menu = (event: Event) => event.preventDefault()
    window.addEventListener('contextmenu', menu)
    return () => {
      observer.disconnect()
      window.removeEventListener('contextmenu', menu)
    }
  }, [])
}
