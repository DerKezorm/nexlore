// @vitest-environment jsdom
/**
 * "Aus Immich" at the toolbar's clip (the shared module immich, as in nexnotes B17): with the account's Immich connected
 * the clip opens a menu with "Picture or file" and "From Immich"; without, it opens the file picker at once as before.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { EditorCommand, EditorStatus } from '../editor/editor'
import type { MenuItem } from '../lib/menu'
import { EditorToolbar, type ToolbarTarget } from './EditorToolbar'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }))

const STATUS: EditorStatus = {
  marks: [], block: 'text', list: null, quote: false, table: false, headerRow: false,
  canUndo: false, canRedo: false, canIndent: false, canOutdent: false,
}

let root: Root
let box: HTMLDivElement
let ran: EditorCommand[]
let menus: MenuItem[][]

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
  ran = []
  menus = []
})

afterEach(() => {
  act(() => root.unmount())
  box.remove()
})

function show(immich: boolean) {
  const target: ToolbarTarget = { run: (command) => void ran.push(command), status: () => STATUS, subscribe: () => () => undefined }
  act(() =>
    root.render(
      <EditorToolbar
        editor={target}
        mode="visual"
        onMode={() => undefined}
        onHide={() => undefined}
        lines={false}
        onLines={() => undefined}
        openMenu={(_x, _y, items) => void menus.push(items)}
        immich={immich}
      />,
    ),
  )
  return box.querySelector<HTMLButtonElement>('[data-tool="attachment"]')!
}

it('without Immich the clip picks files at once', () => {
  const clip = show(false)
  expect(clip.getAttribute('aria-haspopup')).toBeNull()
  act(() => clip.click())
  expect(ran).toEqual(['attachment'])
  expect(menus).toEqual([])
})

it('with Immich connected the clip is a menu: files, or From Immich', () => {
  const clip = show(true)
  expect(clip.getAttribute('aria-haspopup')).toBe('menu')
  act(() => clip.click())
  expect(ran).toEqual([])
  const items = menus[0].filter((item): item is Extract<MenuItem, { onSelect: () => void }> => typeof item === 'object' && 'onSelect' in item)
  expect(items.map((item) => item.label)).toEqual(['editor.slash.attachment', 'editor.slash.immich'])
  items[1].onSelect()
  items[0].onSelect()
  expect(ran).toEqual(['immich', 'attachment'])
})
