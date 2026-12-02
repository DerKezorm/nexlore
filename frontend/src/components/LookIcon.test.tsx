// @vitest-environment jsdom
/**
 * 1.22.0: the symbol of a space or folder is one of the kit's catalogue, drawn by the kit's `SymbolMark`; without one,
 * or with a name the catalogue lacks, nexlore's own mark stands in (the folder, the templates …).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ownMark } from '../lib/looks'
import { LookIcon } from './LookIcon'

let root: Root
let box: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
})

afterEach(() => {
  act(() => root.unmount())
  box.remove()
})

function drawn(element: React.ReactElement): { symbol: string | undefined; kit: boolean; classes: string } {
  act(() => root.render(element))
  const svg = box.querySelector('svg')!
  return { symbol: svg.dataset.symbol, kit: svg.classList.contains('lucide'), classes: svg.getAttribute('class') ?? '' }
}

describe('the symbol of a space or folder', () => {
  it("draws a name of the kit's catalogue with the kit, in the size asked for", () => {
    expect(drawn(<LookIcon name="network" className="h-3.5 w-3.5" />)).toMatchObject({ symbol: 'network', kit: true })
    expect(drawn(<LookIcon name="code-xml" className="h-3.5 w-3.5" />).classes).toContain('h-3.5')
  })

  it("draws nexlore's own mark for none and for a name the catalogue lacks", () => {
    expect(drawn(<LookIcon name={null} />)).toMatchObject({ symbol: 'folder', kit: false })
    expect(drawn(<LookIcon name="sprout" fallback="space" />)).toMatchObject({ symbol: 'space', kit: false })
    // A name of before (`l:server`) is none of the catalogue either.
    expect(drawn(<LookIcon name="l:server" />)).toMatchObject({ symbol: 'folder', kit: false })
  })

  it("takes nexlore's own marks by their names on the map, else the folder", () => {
    expect([ownMark('template'), ownMark('sparkle'), ownMark('no-such'), ownMark(null)]).toEqual(['template', 'sparkle', 'folder', 'folder'])
  })
})
