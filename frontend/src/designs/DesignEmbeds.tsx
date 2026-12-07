/**
 * Designs from nexdesign in a page (`designs/line.ts`), in the editor and in the reading view: each gets its block
 * (`DesignBlock`) in a holder, the way drawings get theirs (`components/InkEmbeds.tsx`).
 *
 * - In the editor the live preview leaves a holder for each design's paragraph (`editor/live.ts`); "Auffrischen" and
 *   "Design entfernen" change that paragraph.
 * - In the reading view a design is a picture and a link in one paragraph; the paragraph becomes the holder (read only).
 */
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { EditorView } from '@milkdown/kit/prose/view'

import { DesignBlock } from './DesignBlock'
import { designOf, removeDesign, replaceDesign, type PlacedDesign } from './line'

type Holder = { holder: HTMLElement; href: string; name: string; picture: string }

/** The holders the live preview left in the editor, as they are now. */
function editorHolders(root: HTMLElement): Holder[] {
  return [...root.querySelectorAll<HTMLElement>('.nx-embed-design[data-href]')].map((holder) => ({
    holder,
    href: holder.dataset.href ?? '',
    name: holder.dataset.name ?? '',
    picture: holder.dataset.picture ?? '',
  }))
}

/**
 * In the editor: holders come and go as ProseMirror draws its decorations. `note` and `view` only where the page may
 * be written: then the block refreshes and removes.
 */
export function DesignWidgets({
  host,
  note,
  view,
  onPlaced,
}: {
  host: RefObject<HTMLElement | null>
  note?: string
  view?: () => EditorView | null
  /** A new picture came: the page learns where its file lies before the editor asks. */
  onPlaced?: (made: PlacedDesign) => void
}) {
  const [holders, setHolders] = useState<Holder[]>([])
  useEffect(() => {
    const root = host.current
    if (!root) return
    const look = () => {
      const found = editorHolders(root)
      setHolders((before) => (before.length === found.length && before.every((item, at) => item.holder === found[at].holder) ? before : found))
    }
    look()
    const watcher = new MutationObserver((changes) => {
      if (changes.some((change) => [...change.addedNodes, ...change.removedNodes].some((node) => node instanceof HTMLElement && (node.matches('.nx-embed-design') || !!node.querySelector('.nx-embed-design'))))) look()
    })
    watcher.observe(root, { childList: true, subtree: true })
    return () => watcher.disconnect()
  }, [host])
  const editable = note !== undefined && !!view
  return (
    <>
      {holders.map((item, index) =>
        createPortal(
          <DesignBlock
            href={item.href}
            name={item.name}
            picture={item.picture}
            note={editable ? note : undefined}
            onRefreshed={
              editable
                ? (made) => {
                    const now = view?.()
                    if (!now) return
                    onPlaced?.(made)
                    replaceDesign(now, item.holder, made)
                  }
                : undefined
            }
            onRemove={
              editable
                ? () => {
                    const now = view?.()
                    if (now) removeDesign(now, item.holder)
                  }
                : undefined
            }
          />,
          item.holder,
          `design:${index}:${item.href}`,
        ),
      )}
    </>
  )
}

/** In the reading view: a paragraph of a picture and a link to a design (nothing else) shows the design's block. */
export function DesignEmbeds({ article, html }: { article: RefObject<HTMLElement | null>; html: string }) {
  const [holders, setHolders] = useState<Holder[]>([])
  useLayoutEffect(() => {
    const root = article.current
    if (!root) return setHolders([])
    const found: Holder[] = []
    for (const link of root.querySelectorAll<HTMLAnchorElement>('p > a[href*="#nexlore-design="]')) {
      const paragraph = link.parentElement!
      const href = link.getAttribute('href') ?? ''
      const elements = [...paragraph.children]
      const picture = elements[0]
      const words = [...paragraph.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent ?? '').join('')
      if (!designOf(href) || elements.length !== 2 || elements[1] !== link || !(picture instanceof HTMLImageElement) || words.trim()) continue
      const holder = document.createElement('span')
      holder.className = 'nn-embed-design block'
      paragraph.replaceChildren(holder)
      found.push({ holder, href, name: link.textContent ?? '', picture: picture.getAttribute('src') ?? '' })
    }
    setHolders(found)
  }, [article, html])
  return <>{holders.map((item, index) => createPortal(<DesignBlock href={item.href} name={item.name} picture={item.picture} />, item.holder, `design:${index}:${item.href}`))}</>
}
