/**
 * A design from nexdesign in a page ("Einfügen › Design", module verbinden 0.5.0): one paragraph of its own, readable
 * in Obsidian, the picture as a wiki embed and the design's name linking to it in nexdesign, the moment of the picture
 * in the link's fragment (`backend/app/services/designs.py`):
 *
 *     ![[Summer party.jpg]] [Summer party](https://design.example.com/design/abc123#nexlore-design=2026-12-07T13:30:05Z)
 *
 * The live preview (`editor/live.ts`) shows such a paragraph as the design's block, the reading view too
 * (`DesignEmbeds.tsx`); with the caret in it, its text comes back to edit.
 */
import type { Node as ProseNode, Schema } from '@milkdown/kit/prose/model'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'

/** The link of a design: `<nexdesign>/design/<id>#nexlore-design=<UTC moment>`. */
const HREF = /^(https?:\/\/[^#\s]+?)\/design\/([A-Za-z0-9_-]{1,64})#nexlore-design=(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)$/i
/** The embed at the start of the paragraph, then one blank. */
const EMBED = /^!\[\[([^[\]|#\n]+)\]\] /

export type DesignAddress = { base: string; design: string; at: Date }

/** The parts of a design's link, or null for any other link. */
export function designOf(href: string | null | undefined): DesignAddress | null {
  const found = HREF.exec((href ?? '').trim())
  if (!found) return null
  const at = new Date(found[3])
  return Number.isNaN(at.getTime()) ? null : { base: found[1], design: found[2], at }
}

/** The design in nexdesign without the fragment: where a click leads. */
export function designPage(href: string): string {
  return href.replace(/#.*$/, '')
}

/** What the server answers when a design goes in or gets a new picture. */
export type PlacedDesign = { embed: string; path: string; name: string; href: string }

export type DesignLine = {
  /** The embed's target (`Summer party.jpg`). */
  target: string
  name: string
  href: string
}

/**
 * The design a paragraph holds, or null: the embed, one blank, and after it nothing but words carrying one link to a
 * design.
 */
export function designLine(node: ProseNode): DesignLine | null {
  if (node.type.name !== 'paragraph' || node.childCount < 2) return null
  const text = node.textContent
  const embed = EMBED.exec(text)
  if (!embed || text.length === embed[0].length) return null
  let offset = 0
  let href: string | null = null
  let ok = true
  node.forEach((child) => {
    if (!ok) return
    const start = offset
    offset += child.nodeSize
    if (!child.isText) {
      ok = false
      return
    }
    const link = child.marks.find((mark) => mark.type.name === 'link')
    if (offset <= embed[0].length) {
      // The embed and its blank carry no link.
      if (link) ok = false
      return
    }
    // Text that starts before the end of the embed and runs past it: the name is not on its own.
    if (start < embed[0].length) {
      ok = false
      return
    }
    const target = link ? String(link.attrs.href ?? '') : ''
    if (!link || !designOf(target) || (href !== null && href !== target)) ok = false
    else href = target
  })
  if (!ok || href === null) return null
  return { target: embed[1], name: text.slice(embed[0].length), href }
}

/** The inside of a design's paragraph. */
function inside(schema: Schema, made: PlacedDesign): ProseNode[] {
  return [schema.text(`${made.embed} `), schema.text(made.name || 'Design', [schema.marks.link.create({ href: made.href })])]
}

/**
 * A design as a paragraph of its own: in place of the empty paragraph the caret is in (with a new empty one after it
 * for the caret), else after the block the caret is in; never with the caret inside, so its block shows at once.
 */
export function insertDesign(view: EditorView, made: PlacedDesign): void {
  const { state } = view
  const { $from } = state.selection
  const paragraph = state.schema.nodes.paragraph
  const line = paragraph.create(null, inside(state.schema, made))
  if ($from.parent.type === paragraph && $from.parent.content.size === 0 && $from.depth > 0) {
    const start = $from.before()
    const tr = state.tr.replaceWith(start, $from.after(), [line, paragraph.create()])
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, start + line.nodeSize + 1)).scrollIntoView())
    return
  }
  const at = $from.depth > 0 ? $from.after(1) : state.selection.to
  view.dispatch(state.tr.insert(at, line).scrollIntoView())
}

/** The paragraph of the design whose block stands in `holder`, as [start, end], or null when it is gone. */
function paragraphOf(view: EditorView, holder: HTMLElement): [number, number] | null {
  if (!holder.isConnected || !view.dom.contains(holder)) return null
  let at: number
  try {
    at = view.posAtDOM(holder, 0)
  } catch {
    return null
  }
  const $at = view.state.doc.resolve(at)
  if ($at.depth === 0 || !designLine($at.parent)) return null
  return [$at.before(), $at.after()]
}

/** "Auffrischen": the new picture and link in the paragraph of the design (one step that undo takes back). */
export function replaceDesign(view: EditorView, holder: HTMLElement, made: PlacedDesign): boolean {
  const found = paragraphOf(view, holder)
  if (!found) return false
  view.dispatch(view.state.tr.replaceWith(found[0] + 1, found[1] - 1, inside(view.state.schema, made)))
  return true
}

/** "Design entfernen": the paragraph goes; the design stays in nexdesign, the picture in the attachments. */
export function removeDesign(view: EditorView, holder: HTMLElement): boolean {
  const found = paragraphOf(view, holder)
  if (!found) return false
  view.dispatch(view.state.tr.delete(found[0], found[1]))
  view.focus()
  return true
}
