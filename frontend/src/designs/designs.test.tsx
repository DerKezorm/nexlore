// @vitest-environment jsdom
/**
 * "Einfügen › Design" (module verbinden 0.5.0): the paragraph of a design and its link, the dialog in its states (not
 * connected with the way to the card, no designs yet, no hits, more than shown, "Einfügen" only with a choice) and the
 * block in the page ("Auffrischen" only with nexdesign connected and the page writable, the sentence otherwise, a
 * refusal keeps the picture, the name as text).
 */
import { Schema } from '@milkdown/kit/prose/model'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api, ApiError } from '../api/client'
import { forgetDesignsStatus } from './api'
import { DesignBlock } from './DesignBlock'
import { DesignDialog } from './DesignDialog'
import { designLine, designOf, designPage, type PlacedDesign } from './line'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key), i18n: { language: 'en' } }),
}))
vi.mock('../state/auth', () => ({ useAuth: () => ({ me: { id: 7 } }) }))
vi.mock('../lib/errors', () => ({ errorText: (code: string) => `errors.byCode.${code}` }))
vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), api: vi.fn() }))

const HREF = 'https://design.example.com/design/dsg_poster1#nexlore-design=2026-12-07T13:30:05Z'

type Call = { path: string; options?: { method?: string; query?: Record<string, string>; body?: Record<string, unknown> } }
let calls: Call[]
let answer: (call: Call) => unknown

let root: Root
let box: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    }
  }
  calls = []
  answer = () => ({ connected: true })
  vi.mocked(api).mockImplementation(async (path: string, options?: unknown) => {
    const call = { path, options: options as Call['options'] }
    calls.push(call)
    const result = answer(call)
    if (result instanceof Error) throw result
    return result as never
  })
  forgetDesignsStatus()
  box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
})

afterEach(() => {
  act(() => root.unmount())
  box.remove()
})

async function settle(ms = 0): Promise<void> {
  await act(async () => {
    await new Promise((done) => setTimeout(done, ms))
  })
}

async function click(element: Element | null): Promise<void> {
  expect(element).not.toBeNull()
  await act(async () => {
    ;(element as HTMLElement).click()
  })
  await settle()
}

async function type(element: Element | null, value: string): Promise<void> {
  const input = element as HTMLInputElement
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const find = (id: string) => box.querySelector(`[data-testid="${id}"]`)

describe('the paragraph of a design', () => {
  const schema = new Schema({
    nodes: { doc: { content: 'block+' }, paragraph: { group: 'block', content: 'inline*' }, text: { group: 'inline' }, image: { group: 'inline', inline: true } },
    marks: { link: { attrs: { href: {} } } },
  })
  const link = (href: string) => schema.marks.link.create({ href })

  it('reads the parts of a design link and nothing else', () => {
    const address = designOf(HREF)!
    expect(address.base).toBe('https://design.example.com')
    expect(address.design).toBe('dsg_poster1')
    expect(address.at.toISOString()).toBe('2026-12-07T13:30:05.000Z')
    expect(designPage(HREF)).toBe('https://design.example.com/design/dsg_poster1')
    expect(designOf('https://design.example.com/design/dsg_poster1')).toBeNull()
    expect(designOf('https://design.example.com/board/dsg_poster1#nexlore-design=2026-12-07T13:30:05Z')).toBeNull()
    expect(designOf('javascript:alert(1)//design/x#nexlore-design=2026-12-07T13:30:05Z')).toBeNull()
    expect(designOf(null)).toBeNull()
  })

  it('finds the design in its paragraph: the embed, one blank, the name linking to it', () => {
    const line = schema.node('paragraph', null, [schema.text('![[Summer party.jpg]] '), schema.text('Summer party', [link(HREF)])])
    expect(designLine(line)).toEqual({ target: 'Summer party.jpg', name: 'Summer party', href: HREF })
  })

  it('leaves other paragraphs alone', () => {
    const p = (...children: Parameters<typeof schema.node>[2][]) => schema.node('paragraph', null, children.flat() as never)
    // An ordinary link after the picture.
    expect(designLine(p(schema.text('![[a.jpg]] '), schema.text('a', [link('https://example.com/a')])))).toBeNull()
    // Words without a link after the design.
    expect(designLine(p(schema.text('![[a.jpg]] '), schema.text('a', [link(HREF)]), schema.text(' and more')))).toBeNull()
    // No embed at the start.
    expect(designLine(p(schema.text('see '), schema.text('a', [link(HREF)])))).toBeNull()
    // Two different designs.
    const other = HREF.replace('dsg_poster1', 'dsg_other')
    expect(designLine(p(schema.text('![[a.jpg]] '), schema.text('a', [link(HREF)]), schema.text('b', [link(other)])))).toBeNull()
    // The embed itself carries the link.
    expect(designLine(p(schema.text('![[a.jpg]] ', [link(HREF)]), schema.text('a', [link(HREF)])))).toBeNull()
  })
})

function Where() {
  const location = useLocation()
  return <span data-testid="where">{location.pathname + location.hash}</span>
}

async function showDialog(onPlaced: (made: PlacedDesign) => void = () => undefined, onClose: () => void = () => undefined) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <DesignDialog note="Haus/Fest.md" onPlaced={onPlaced} onClose={onClose} />
        <Where />
      </MemoryRouter>,
    )
  })
  // The status, then the search after its pause.
  await settle(320)
}

describe('the dialog', () => {
  it('without nexdesign connected says so and leads to its card', async () => {
    answer = () => ({ connected: false })
    const closed = vi.fn()
    await showDialog(undefined, closed)
    expect(find('design-not-connected')?.textContent).toBe('designs.dialog.notConnected')
    expect(calls.some((call) => call.path === '/api/nexdesign/designs')).toBe(false)
    await click(find('design-to-connections'))
    expect(closed).toHaveBeenCalled()
    expect(find('where')?.textContent).toBe('/settings/connections#nexdesign')
  })

  it('with no designs yet says to make one first', async () => {
    answer = (call) => (call.path.endsWith('/status') ? { connected: true } : { designs: [], more: false })
    await showDialog()
    expect(find('design-none')?.textContent).toBe('designs.dialog.noneTitledesigns.dialog.noneText')
    expect(calls.find((call) => call.path === '/api/nexdesign/designs')?.options?.query).toEqual({ q: '' })
  })

  it('words without a hit say that none fits', async () => {
    answer = (call) => (call.path.endsWith('/status') ? { connected: true } : { designs: [], more: false })
    await showDialog()
    await type(box.querySelector('input'), 'Kim')
    await settle(320)
    expect(find('design-none')?.textContent).toBe('designs.dialog.noHits')
    expect(calls.at(-1)?.options?.query).toEqual({ q: 'Kim' })
  })

  it('names the designs as text, says when there are more and inserts only a chosen one', async () => {
    const made: PlacedDesign = { embed: '![[Summer party.jpg]]', path: 'Haus/Attachments/Summer party.jpg', name: 'Summer party', href: HREF }
    answer = (call) => {
      if (call.path.endsWith('/status')) return { connected: true }
      if (call.options?.method === 'POST') return made
      return { designs: [{ id: 'dsg_poster1', name: 'Summer <b>party</b>', updated: null }, { id: 'dsg_two', name: 'Flyer', updated: null }], more: true }
    }
    const placed = vi.fn()
    const closed = vi.fn()
    await showDialog(placed, closed)
    const results = box.querySelectorAll('[data-testid="design-result"]')
    expect(results).toHaveLength(2)
    expect(results[0].textContent).toBe('Summer <b>party</b>')
    expect(box.querySelector('b')).toBeNull()
    expect(box.querySelector('[data-testid="design-thumb"]')?.getAttribute('src')).toBe('/api/nexdesign/designs/dsg_poster1/picture')
    expect(find('design-more')?.textContent).toBe('designs.dialog.more')
    const insert = find('design-insert') as HTMLButtonElement
    expect(insert.disabled).toBe(true)
    await click(results[0])
    expect(insert.disabled).toBe(false)
    await click(insert)
    const post = calls.find((call) => call.options?.method === 'POST')
    expect(post?.path).toBe('/api/nexdesign/designs')
    expect(post?.options?.body).toEqual({ note: 'Haus/Fest.md', design: 'dsg_poster1', href: null })
    expect(placed).toHaveBeenCalledWith(made)
    expect(closed).toHaveBeenCalled()
  })

  it('a refused insert stays open and says why', async () => {
    answer = (call) => {
      if (call.path.endsWith('/status')) return { connected: true }
      if (call.options?.method === 'POST') return new ApiError(404, 'design_gone')
      return { designs: [{ id: 'dsg_poster1', name: 'Poster', updated: null }], more: false }
    }
    const closed = vi.fn()
    await showDialog(undefined, closed)
    await click(find('design-result'))
    await click(find('design-insert'))
    expect(find('design-dialog-problem')?.textContent).toBe('errors.byCode.design_gone')
    expect(closed).not.toHaveBeenCalled()
  })
})

async function showBlock(props: Partial<Parameters<typeof DesignBlock>[0]> = {}) {
  await act(async () => {
    root.render(<DesignBlock href={HREF} name="Summer <b>party</b>" picture="/api/files/Haus/Attachments/Summer.jpg" {...props} />)
  })
  await settle()
}

describe('the block in the page', () => {
  it('shows the picture, the name as text, when it was taken and the way to nexdesign', async () => {
    await showBlock()
    expect(find('design-picture')?.getAttribute('src')).toBe('/api/files/Haus/Attachments/Summer.jpg')
    expect(find('design-name')?.textContent).toBe('Summer <b>party</b>')
    expect(box.querySelector('b')).toBeNull()
    expect(find('design-taken')?.textContent).toMatch(/^designs\.taken \{"when":".*2026.*"\}$/)
    expect(find('design-open')?.getAttribute('href')).toBe('https://design.example.com/design/dsg_poster1')
    expect(find('design-picture-link')?.getAttribute('href')).toBe('https://design.example.com/design/dsg_poster1')
  })

  it('read only: no refresh, no remove, no sentence about the connection', async () => {
    await showBlock()
    expect(find('design-refresh')).toBeNull()
    expect(find('design-remove')).toBeNull()
    expect(find('design-not-connected')).toBeNull()
  })

  it('writable without nexdesign connected: the sentence instead of "Auffrischen"', async () => {
    answer = () => ({ connected: false })
    await showBlock({ note: 'Haus/Fest.md', onRefreshed: () => undefined, onRemove: () => undefined })
    expect(find('design-refresh')).toBeNull()
    expect(find('design-not-connected')?.textContent).toBe('designs.notConnected')
    expect(find('design-remove')).not.toBeNull()
  })

  it('"Auffrischen" asks for a new picture of this design with its link', async () => {
    const made: PlacedDesign = { embed: '![[Summer party 2.jpg]]', path: 'Haus/Attachments/Summer party 2.jpg', name: 'Summer party', href: HREF }
    answer = (call) => (call.options?.method === 'POST' ? made : { connected: true })
    const refreshed = vi.fn()
    await showBlock({ note: 'Haus/Fest.md', onRefreshed: refreshed, onRemove: () => undefined })
    await click(find('design-refresh'))
    const post = calls.find((call) => call.options?.method === 'POST')
    expect(post?.options?.body).toEqual({ note: 'Haus/Fest.md', design: 'dsg_poster1', href: HREF })
    expect(refreshed).toHaveBeenCalledWith(made)
    expect(find('design-problem')).toBeNull()
  })

  it('a refusal keeps the picture and says why', async () => {
    answer = (call) => (call.options?.method === 'POST' ? new ApiError(502, 'nexdesign_unreachable') : { connected: true })
    const refreshed = vi.fn()
    await showBlock({ note: 'Haus/Fest.md', onRefreshed: refreshed, onRemove: () => undefined })
    await click(find('design-refresh'))
    expect(refreshed).not.toHaveBeenCalled()
    expect(find('design-problem')?.textContent).toBe('errors.byCode.nexdesign_unreachable')
    expect(find('design-picture')?.getAttribute('src')).toBe('/api/files/Haus/Attachments/Summer.jpg')
  })

  it('"Design entfernen" hands over to the page', async () => {
    const removed = vi.fn()
    await showBlock({ note: 'Haus/Fest.md', onRefreshed: () => undefined, onRemove: removed })
    await click(find('design-remove'))
    expect(removed).toHaveBeenCalled()
  })
})
