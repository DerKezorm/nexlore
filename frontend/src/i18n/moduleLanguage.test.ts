/* sprachen 1.1.0, ui 1.4.0 (nexmail Issue #24): a language of the operator reaches the modules too. Its file carries
   the words of their cards under `_module` (ui kit, geraete …); after switching, the modules take them through
   `ownTexts`, and back on a built-in language without a file their own tables stand there again. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { DEVICE_TEXTS } from '../vendor/nexgeraete/geraete'
import { NEXUI_TEXTS, ownTexts } from '../vendor/nexui'
import { changeLanguage, resetAddedLanguages, startI18n } from '.'

/** The way to the first text of a table ("devices.title"). */
function firstText(tree: unknown, way: string[] = []): string[] {
  if (typeof tree === 'string') return way
  for (const [key, value] of Object.entries(tree as Record<string, unknown>)) {
    const found = firstText(value, [...way, key])
    if (found.length) return found
  }
  return []
}
const WAY = firstText(DEVICE_TEXTS.en)
const at = (tree: unknown): unknown => WAY.reduce<unknown>((here, part) => (here as Record<string, unknown>)[part], tree)
const devices = WAY.reduceRight<unknown>((inner, part) => ({ [part]: inner }), 'Eerste')

const FILE = { common: { close: 'Sluiten' }, _module: { ui: { copy: 'Kopiëren' }, geraete: devices } }

/** Node brings a localStorage of its own that shadows jsdom's; a plain one in memory instead. */
function memoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, String(value)),
  }
}

beforeAll(async () => {
  vi.stubGlobal('localStorage', memoryStorage())
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.endsWith('/api/locales')) {
        return new Response(JSON.stringify([{ code: 'nl', name: 'Nederlands', keys: 3, built_in: false, own: true }]), { status: 200 })
      }
      if (path.endsWith('/api/locales/nl')) return new Response(JSON.stringify(FILE), { status: 200 })
      return new Response('{}', { status: 404 })
    }),
  )
  resetAddedLanguages()
  await startI18n()
})

afterAll(() => vi.unstubAllGlobals())

describe('a language of the operator in the modules', () => {
  it('hands its module words on and takes them back on a switch', async () => {
    await changeLanguage('en')
    expect(ownTexts('ui', NEXUI_TEXTS.en)).toBe(NEXUI_TEXTS.en)

    await changeLanguage('nl')
    expect(document.documentElement.lang).toBe('nl')
    expect(ownTexts('ui', NEXUI_TEXTS.en).copy).toBe('Kopiëren')
    expect(WAY.length).toBeGreaterThan(0)
    expect(at(ownTexts('geraete', DEVICE_TEXTS.en))).toBe('Eerste')

    await changeLanguage('de')
    expect(ownTexts('ui', NEXUI_TEXTS.de)).toBe(NEXUI_TEXTS.de)
  })
})
