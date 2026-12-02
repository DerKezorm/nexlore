// @vitest-environment jsdom
/**
 * Taking the files chosen in "Aus Immich" (the shared module immich): one after the other, in the order chosen, each
 * with the place it goes (a note or a canvas) and the form; one refused gives null in its place and its code to the
 * page, the others land.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { ImmichAsset } from '../vendor/neximmich'
import { takeFromImmich } from './api'

const asset = (id: string, name: string): ImmichAsset => ({ id, kind: 'image', taken_at: '2026-11-20T10:00:00+00:00', duration_ms: null, size: 1000, name })

let asked: { path: string; body: unknown; tab: string | null }[]

beforeEach(() => {
  asked = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname
      asked.push({ path, body: init?.body ? JSON.parse(String(init.body)) : null, tab: new Headers(init?.headers).get('X-Nexlore-Client') })
      if (path.includes('/b2/')) {
        return new Response(JSON.stringify({ detail: { code: 'quota_exceeded', message: 'full' } }), { status: 413, headers: { 'Content-Type': 'application/json' } })
      }
      const name = path.includes('/a1/') ? 'IMG_1.JPG' : 'IMG_3.JPG'
      return new Response(JSON.stringify({ path: `Holiday/Attachments/${name}`, link: `Attachments/${name}`, size: 1, kind: 'jpeg', duplicate: false, removed: [], original: null }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
})

afterEach(() => vi.unstubAllGlobals())

it('takes the chosen ones in order into the place, a refused one null with its code', async () => {
  const refused: [string, string][] = []
  const done = await takeFromImmich([asset('a1', 'IMG_1.JPG'), asset('b2', 'IMG_2.JPG'), asset('c3', 'IMG_3.JPG')], 'original', { canvas: 'Holiday/Board.canvas' }, (code, which) =>
    refused.push([code, which.name]),
  )
  expect(asked.map((one) => one.path)).toEqual(['/api/immich/assets/a1/take', '/api/immich/assets/b2/take', '/api/immich/assets/c3/take'])
  expect(asked.every((one) => JSON.stringify(one.body) === JSON.stringify({ form: 'original', target: { canvas: 'Holiday/Board.canvas' } }))).toBe(true)
  expect(asked.every((one) => !!one.tab)).toBe(true)
  expect(done.map((item) => item?.link ?? null)).toEqual(['Attachments/IMG_1.JPG', null, 'Attachments/IMG_3.JPG'])
  expect(refused).toEqual([['quota_exceeded', 'IMG_2.JPG']])
})
