/**
 * "Aus Immich" in the note's editor (the shared module immich): the entry in "/" stands beside "Picture or file" only
 * while the account's Immich is connected (built anew when the connection changes: Crepe keeps a menu per filter), and what the dialog took lands where the
 * caret is, written as an upload's links are (a picture embedded, any other file a link).
 */
import { TextSelection } from '@milkdown/kit/prose/state'
import { afterEach, expect, it } from 'vitest'

import type { Inserted } from './editor'
import { openEditor } from './harness'

type Open = Awaited<ReturnType<typeof openEditor>>
const opened: Open[] = []
afterEach(async () => {
  for (const editor of opened.splice(0)) await editor.close()
})

const TAKEN: (Inserted | null)[] = [
  { link: 'Attachments/IMG_1234.JPG', name: 'IMG_1234.JPG', image: true },
  null,
  { link: 'Attachments/CLIP.MP4', name: 'CLIP.MP4', image: false },
]

type Connected = { now: boolean; tell?: () => void }

async function open(connected: Connected, picks: { count: number }): Promise<Open> {
  const editor = await openEditor('# Holiday\n\nBeach.\n', {
    files: {
      src: (written) => written,
      upload: async () => [],
      immich: {
        offered: () => connected.now,
        subscribe: (changed) => {
          connected.tell = changed
          return () => undefined
        },
        pick: async () => {
          picks.count += 1
          return TAKEN
        },
      },
    },
  })
  opened.push(editor)
  return editor
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 60))

/** The entries of the slash menu after typing "/" on a line of its own. */
async function slashEntries(editor: Open): Promise<HTMLElement[]> {
  const { view } = editor
  const end = view.state.doc.content.size
  view.dispatch(view.state.tr.insert(end, view.state.schema.nodes.paragraph.create()))
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.doc.content.size - 1)))
  view.focus()
  view.dispatch(view.state.tr.insertText('/'))
  await settle()
  return [...document.querySelectorAll<HTMLElement>('.milkdown-slash-menu li')]
}

it('offers "From Immich" in "/" only while Immich is connected, and links what it took at the caret', async () => {
  const connected: Connected = { now: false }
  const picks = { count: 0 }
  const editor = await open(connected, picks)
  let entries = await slashEntries(editor)
  expect(entries.some((entry) => entry.textContent?.includes('Picture or file'))).toBe(true)
  expect(entries.some((entry) => entry.textContent?.includes('From Immich'))).toBe(false)
  editor.view.dispatch(editor.view.state.tr.delete(editor.view.state.selection.from - 1, editor.view.state.selection.from))
  await settle()
  connected.now = true
  connected.tell!()
  entries = await slashEntries(editor)
  const immich = entries.find((entry) => entry.textContent?.includes('From Immich'))
  expect(immich).toBeTruthy()
  // Crepe runs an entry on pointerdown then pointerup, as a tap or a click does.
  immich!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  immich!.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
  await settle()
  expect(picks.count).toBe(1)
  const written = editor.markdown()
  expect(written).toContain('![](Attachments/IMG_1234.JPG)')
  expect(written).toContain('[CLIP.MP4](Attachments/CLIP.MP4)')
  expect(written).not.toContain('/![')
})

it('the command "immich" (toolbar, menu, palette) links what was taken where the caret is', async () => {
  const picks = { count: 0 }
  const editor = await open({ now: true }, picks)
  const { view } = editor
  view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)))
  editor.run('immich')
  await settle()
  expect(picks.count).toBe(1)
  expect(editor.markdown()).toMatch(/Beach\.[\s\S]*!\[\]\(Attachments\/IMG_1234\.JPG\)[\s\S]*\[CLIP\.MP4\]\(Attachments\/CLIP\.MP4\)/)
})
