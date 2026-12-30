/**
 * The server's vault API. Every call names this browser tab in `X-Nexlore-Client`: an edit lock belongs to a tab,
 * so the same person in two tabs cannot type over themselves.
 *
 * Errors come back as `ApiError` with the server's code; the page builds its sentence from `errors.byCode`.
 */

import { nameRefused } from '../lib/errors'
import type { AtlasData } from '../graph/atlas'
import { readerNow } from '../lib/everyday'
import type { Appearance } from '../lib/appearance'
import type { Colours, Weak } from '../lib/themes'
import type { SecurityCalls } from '../vendor/nexkonten/SecurityBoxes'
import type { AuthentikAddress, MyOidcProvider } from '../vendor/nexoidc/oidc'

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly values: Record<string, unknown> = {},
  ) {
    super(code)
  }
}

const CLIENT_KEY = 'nexlore.client'
/** Sent on `window` when a request finds that the session is gone: the page goes back to the sign-in. */
export const SIGNED_OUT_EVENT = 'nexlore:signed-out'
/** What a signed-out page still asks for. */
const OPEN_WHEN_SIGNED_OUT = /^\/api\/(auth|setup|locales|oidc|public|invite|reset|email)(\/|$)/
let signedOut = false

/** Once signed out, nothing but signing in goes out: the goodbye of a closing note or a poll still running would
 * only meet 401 (P1.23). Such a call never settles; nobody is left to wait for it. */
export function setSignedOut(value: boolean): void {
  signedOut = value
}

/** Whether the account signed itself out here (not a session that ran out): then the sign-in page asks for nothing
 * to come back to, the place one left from was the settings. */
export function signedOutHere(): boolean {
  return signedOut
}

function randomId(): string {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  return 'tab-' + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

let clientId: string | null = null

/** One id per tab: sessionStorage survives a reload of the tab but is not shared with other tabs. */
export function tabId(): string {
  if (clientId) return clientId
  try {
    clientId = sessionStorage.getItem(CLIENT_KEY)
    if (!clientId) {
      clientId = randomId()
      sessionStorage.setItem(CLIENT_KEY, clientId)
    }
  } catch {
    clientId = randomId()
  }
  return clientId
}

type Options = {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  query?: Record<string, string | number | string[] | undefined>
  body?: unknown
  form?: FormData
  keepalive?: boolean
  /** The answer is a file (a backup archive), not JSON. */
  blob?: boolean
}

/** How often a read or a save is tried again when the server says it is busy (503 `busy`), and how long apart. */
const BUSY_TRIES = 3
const BUSY_WAIT_MS = 1500

export async function api<T>(path: string, options: Options = {}): Promise<T> {
  // Reading and saving are safe to send again (a save carries its base, a repeat changes nothing); making things is not.
  const repeatable = (options.method ?? 'GET') === 'GET' || options.method === 'PUT'
  for (let attempt = 1; ; attempt++) {
    try {
      return await once<T>(path, options)
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'busy' && repeatable && attempt < BUSY_TRIES)) throw error
      await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS))
    }
  }
}

async function once<T>(path: string, options: Options): Promise<T> {
  const url = new URL(path, window.location.origin)
  if (signedOut && !OPEN_WHEN_SIGNED_OUT.test(url.pathname)) return new Promise<T>(() => undefined)
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (Array.isArray(value)) for (const item of value) url.searchParams.append(key, item)
    else if (value !== undefined) url.searchParams.set(key, String(value))
  }
  const headers: Record<string, string> = { Accept: 'application/json', 'X-Nexlore-Client': tabId() }
  let body: BodyInit | undefined
  if (options.form) body = options.form
  else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  const response = await fetch(url.pathname + url.search, {
    method: options.method ?? 'GET',
    headers,
    body,
    keepalive: options.keepalive,
  })
  if (response.status === 204) return undefined as T
  if (options.blob && response.ok) return (await response.blob()) as T
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    const detail = data?.detail
    if (detail && typeof detail === 'object' && typeof detail.code === 'string') {
      const { code, message: _message, ...values } = detail
      if (code === 'name_invalid') nameRefused(values)
      if (code === 'sign_in_required') window.dispatchEvent(new Event(SIGNED_OUT_EVENT))
      throw new ApiError(response.status, code, values)
    }
    throw new ApiError(response.status, response.status === 401 ? 'sign_in_required' : 'internal_error')
  }
  return data as T
}

/** A right in a space, by the names of the shared module teilen (1.20.0; `edit` was `write` before). */
export type Role = 'read' | 'edit' | 'manage'
export type Space = {
  id: number
  name: string
  notes: number
  files: number
  role: Role
  /** Where the space keeps its templates and its daily notes. */
  template_folder?: string
  daily_folder?: string
  /** How its daily notes are named (`DD.MM.YYYY`, `lib/dayname`). */
  daily_format?: string
  /** The theme its managers set for the space's notes; empty for none. */
  theme?: string
  /** Whether its managers leave the attachment folders out of the sidebar, and what those folders are called. */
  hide_attachments?: boolean
  attachment_folder?: string
}
export type Lock = { holder: string; mine: boolean; expires_at: string; own?: boolean }
export type NoteData = {
  id: number
  path: string
  title: string
  content: string
  hash: string
  bom: boolean
  readonly: boolean
  size: number
  modified: number
  front: Record<string, unknown> | null
  tags: string[]
  lock: Lock | null
}
export type NoteState = { hash: string; modified: number; lock: Lock | null; comments?: string }
export type Saved = { saved: boolean; hash: string; conflict: string | null }
export type Outgoing = { kind: string; target: string; subpath: string; line: number; path: string | null; title: string | null }
export type Backlink = { path: string; title: string; line: number; kind: string; context?: string | null; subpath?: string }
export type Links = { outgoing: Outgoing[]; backlinks: Backlink[] }
export type Hit = { path: string; title: string; snippet: string }
export type Found = { path: string; title: string; link?: string | null; alias?: string | null }
export type FolderEntry = { name: string; path: string; notes: number; files?: number }
export type FileEntry = { id: number; name: string; path: string; title: string; is_note: boolean; size: number; modified: number }
export type VersionInfo = { id: number; path: string; created_at: string; updated_at: string; source: string; author: string | null; size: number; key_name?: string | null }
export type TrashEntry = { id: string; path: string; files: number; deleted_at: string; how: string; by: string | null }
export type Finding = { count: number; examples: string[] }
export type Report = {
  space: string
  notes: number
  other_files: number
  bytes: number
  links: number
  unresolved_links: Finding
  plugins: Record<string, Finding>
  obsidian: Record<string, number>
  front_matter_errors: Finding
  not_utf8: Finding
  too_large: Finding
  unportable_names: Finding
  case_collisions: Finding
  renamed_on_import: Finding
  hidden_skipped: number
  obsidian_config: boolean
  community_plugins: string[]
}
/** Whether the vault is being read right now; the counts only for the operator, a share for everybody. */
export type IndexProgress = {
  running: boolean
  phase?: string
  percent?: number | null
  done?: number
  total?: number
  /** Grows with every change the index takes in, from wherever it came: the tree loads again when it moved. */
  revision?: number
}

export type IndexState = {
  running: boolean
  phase: string
  done: number
  total: number
  last_at: string | null
  last: { files: number; added: number; changed: number; removed: number; moved: number; held_back: number; seconds: number } | null
  held_back: Record<string, number>
}

export type Uploaded = {
  /** What to link: for a HEIC photo its WebP, else the file itself. */
  path: string
  size: number
  kind: string | null
  /** The space held this content already; nothing new was stored. */
  duplicate: boolean
  /** What came out of it: `location`, `device`, `metadata`, or `unchecked`. */
  removed: string[]
  original: string | null
  /** The link text for the note it was uploaded for, relative and escaped. */
  link: string
}
export type Attachment = { id: number; path: string; size: number; modified: number; owner: string | null; uses: number }
export type Usage = { used: number; quota: number; per_file: number; folder: string; strip_location: boolean }

/** The address a file of the vault is shown or downloaded from. */
export function fileUrl(path: string, download = false): string {
  return `/api/file?path=${encodeURIComponent(path)}${download ? '&download=1' : ''}`
}

/**
 * A file sent as it is, streamed (no form, no copy in memory), with progress. `fetch` cannot report the progress of
 * what it sends, so this is one of the few places left for XMLHttpRequest.
 */
export function uploadFile(
  file: Blob & { name?: string },
  where: { note?: string; folder?: string; canvas?: string; pasted?: boolean; name?: string },
  onProgress?: (share: number) => void,
): Promise<Uploaded> {
  const query = new URLSearchParams({ name: where.name ?? file.name ?? 'file', pasted: where.pasted ? 'true' : 'false' })
  if (where.note) query.set('note', where.note)
  if (where.canvas) query.set('canvas', where.canvas)
  if (where.folder) query.set('folder', where.folder)
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', `/api/attachments?${query}`)
    request.setRequestHeader('X-Nexlore-Client', tabId())
    request.setRequestHeader('Accept', 'application/json')
    request.upload.onprogress = (event) => event.lengthComputable && onProgress?.(event.loaded / event.total)
    request.onerror = () => reject(new ApiError(0, 'network_error'))
    request.onload = () => {
      let data: { detail?: { code?: string; message?: string } & Record<string, unknown> } | Uploaded | null
      try {
        data = JSON.parse(request.responseText)
      } catch {
        data = null
      }
      if (request.status === 201) return resolve(data as Uploaded)
      const detail = (data as { detail?: Record<string, unknown> } | null)?.detail
      if (detail && typeof detail.code === 'string') {
        const { code, message: _message, ...values } = detail
        if (code === 'name_invalid') nameRefused(values)
        return reject(new ApiError(request.status, code as string, values))
      }
      reject(new ApiError(request.status, request.status === 413 ? 'too_large' : 'internal_error'))
    }
    request.send(file)
  })
}

/** A space's or folder's symbol and colour chosen by hand; null: nexlore's own. */
export type Look = { icon: string | null; color: string | null }
/** Space name, then folder within it ("" is the space itself). */
export type Looks = Record<string, Record<string, Look>>

export const looksApi = {
  get: () => api<{ looks: Looks; icons: string[]; colors: string[] }>('/api/looks'),
  put: (path: string, icon: string | null, color: string | null) => api<void>('/api/looks', { method: 'PUT', body: { path, icon, color } }),
}

/** A card of the cover flow (`/api/coverflow`): a space or folder with its cover, or a note with a little of its text. */
export type CoverFolder = {
  kind: 'folder'
  name: string
  path: string
  space: boolean
  folders: number
  notes: number
  /** When the cover was set (part of its address), null without one. */
  cover: number | null
  icon: string | null
  color: string | null
  writable: boolean
}
export type CoverNote = { kind: 'note'; name: string; path: string; modified: number; tags: string[]; excerpt: string; image: string | null }
export type CoverItem = CoverFolder | CoverNote
export type CoverLevel = { path: string; items: CoverItem[]; total_notes: number; writable: boolean }

/** Where a cover picture is shown from; the time it was set makes a new picture a new address. */
export function coverUrl(path: string, version: number): string {
  return `/api/cover?path=${encodeURIComponent(path)}&v=${version}`
}

export const coverflowApi = {
  level: (path: string) => api<CoverLevel>('/api/coverflow', { query: { path: path || undefined } }),
  /** A picture as the body; the server cuts it to three by four at `focus` (0 top or left, 100 bottom or right). */
  setCover: async (path: string, picture: Blob, focus = 50): Promise<{ path: string; cover: number }> => {
    const query = new URLSearchParams({ path, focus: String(focus) })
    const response = await fetch(`/api/cover?${query}`, {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/octet-stream', 'X-Nexlore-Client': tabId() },
      body: picture,
    })
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      const found = data?.detail
      throw new ApiError(response.status, typeof found?.code === 'string' ? found.code : response.status === 413 ? 'too_large' : 'internal_error', found ?? {})
    }
    return data as { path: string; cover: number }
  },
  /** An image file of the vault as the cover. */
  coverFrom: (path: string, source: string, focus = 50) =>
    api<{ path: string; cover: number }>('/api/cover', { method: 'PUT', query: { path, source, focus } }),
  removeCover: (path: string) => api<void>('/api/cover', { method: 'DELETE', query: { path } }),
}

/** A place another note names this one without a link (`/api/mentions`). */
export type Mention = {
  path: string
  title: string
  line: number
  column: number
  words: string
  before: string
  after: string
  /** The wiki link that reaches the note from there. */
  link: string
  writable: boolean
}

export type Cleanup = {
  lonely: { path: string; title: string }[]
  lonely_total: number
  broken: { path: string; title: string; line: number; target: string; kind: string }[]
  broken_total: number
}

/** The calendar subscription of the own account; the address comes once, when it is made. */
export const feedApi = {
  state: () => api<{ allowed: boolean; active: boolean }>('/api/me/calendar-feed'),
  make: () => api<{ path: string }>('/api/me/calendar-feed', { method: 'POST' }),
  stop: () => api<void>('/api/me/calendar-feed', { method: 'DELETE' }),
}

/** A space as one ZIP file: the browser downloads it with the session it has. */
export function spaceZipUrl(space: string): string {
  return `/api/spaces/${encodeURIComponent(space)}/zip`
}

export type ThreadComment = { id: number; author: string; body: string; created_at: string; edited_at: string | null; mine: boolean }
export type Thread = {
  id: number
  quote: string
  before: string
  after: string
  resolved: boolean
  resolved_by: string
  may_resolve: boolean
  comments: ThreadComment[]
}

/** Comments in the margin of a note: in the database, never in the file. */
export const commentsApi = {
  list: (path: string) => api<{ threads: Thread[] }>('/api/comments', { query: { path } }),
  start: (path: string, anchor: { quote: string; before: string; after: string }, body: string) =>
    api<{ id: number }>('/api/comments', { method: 'POST', body: { path, ...anchor, body } }),
  reply: (path: string, thread: number, body: string) => api<{ id: number }>(`/api/comments/${thread}/replies`, { method: 'POST', body: { path, body } }),
  edit: (path: string, id: number, body: string) => api<{ id: number }>(`/api/comments/${id}`, { method: 'PUT', body: { path, body } }),
  remove: (path: string, id: number) => api<void>(`/api/comments/${id}`, { method: 'DELETE', query: { path } }),
  resolve: (path: string, thread: number, done: boolean) => api<void>(`/api/comments/${thread}/resolve`, { method: 'POST', body: { path, done } }),
  people: (path: string, q: string) => api<string[]>('/api/comments/people', { query: { path, q } }),
}

/** Somebody else with the note open: whose picture, and whether it is the one writing. */
export type Present = { id: number; name: string; avatar: string | null; writing: boolean }

export const presenceApi = {
  here: (path: string) => api<{ people: Present[] }>('/api/presence', { method: 'POST', body: { path } }),
  gone: (path: string) => api<void>('/api/presence', { method: 'DELETE', query: { path }, keepalive: true }),
}

export const captureApi = {
  /** Words on top of the space's inbox note; `stamp` is this browser's clock, `language` names a new inbox. */
  put: (space: string, text: string, stamp: string, language: string) =>
    api<{ path: string }>('/api/inbox', { method: 'POST', body: { space, text, stamp, language } }),
}

export const mentionsApi = {
  of: (path: string) => api<{ places: Mention[]; more: boolean }>('/api/mentions', { query: { path } }),
  link: (target: string, place: Mention) =>
    api<{ link: string }>('/api/mentions/link', {
      method: 'POST',
      body: { source: place.path, target, line: place.line, column: place.column, words: place.words },
    }),
  cleanup: (space: string) => api<Cleanup>('/api/cleanup', { query: { space } }),
}

export const vaultApi = {
  spaces: () => api<Space[]>('/api/spaces'),
  /** What lies directly in a space or folder. */
  folder: (path: string, offset?: number, limit?: number) =>
    api<{ path: string; folders: FolderEntry[]; files: FileEntry[]; total_files: number }>('/api/folder', { query: { path, offset, limit } }),
  /** The conflict copies of a note, or for a copy its note. */
  copies: (path: string) => api<{ paths: string[] }>('/api/note/copies', { query: { path } }),
  createSpace: (name: string) => api<Space>('/api/spaces', { method: 'POST', body: { name } }),
  /** Notes by title or name, the best first; nothing typed: the ones changed last. */
  find: (q: string, space?: string, limit = 20) => api<Found[]>('/api/notes/find', { query: { q, space, limit } }),
  /** `source` into `target`: its text to the end, links along, `source` to the trash. */
  merge: (source: string, target: string) => api<{ path: string; rewritten: number }>('/api/notes/merge', { method: 'POST', body: { source, target } }),
  findFolders: (q: string, limit = 20) => api<{ path: string; name: string }[]>('/api/folders/find', { query: { q, limit } }),
  /** The same from a note being edited: its space only, and the link text that reaches each hit from there. */
  findFrom: (q: string, source: string, limit = 8) => api<Found[]>('/api/notes/find', { query: { q, source, limit } }),
  note: (path: string) => api<NoteData>('/api/note', { query: { path } }),
  /** How the note stands on disk, without its text: for noticing changes made elsewhere. */
  noteState: (path: string) => api<NoteState>('/api/note/state', { query: { path } }),
  /** `keepalive`: the request outlives a closing tab. Browsers allow that only for small bodies (64 KB in all). */
  save: (path: string, content: string, baseHash: string, keepalive = false) =>
    api<Saved>('/api/note', { method: 'PUT', body: { path, content, base_hash: baseHash }, keepalive: keepalive && content.length < 60_000 }),
  /** `template`: a template of the same space to start from; its placeholders are filled by the server. */
  create: (folder: string, title: string, content = '', template?: string) =>
    api<NoteData>('/api/notes', { method: 'POST', body: { folder, title, content, template, now: readerNow() } }),
  /** `along`: files only this note uses that go into the trash with it (see `own`). */
  createFolder: (parent: string, name: string, existingOk = false) =>
    api<{ path: string }>('/api/folders', { method: 'POST', body: { parent, name, existing_ok: existingOk } }),
  remove: (path: string, along: string[] = []) => api<{ files: number }>('/api/files', { method: 'DELETE', query: { path, along } }),
  /** The files only this note uses. */
  own: (path: string) => api<{ paths: string[] }>('/api/files/own', { query: { path } }),
  move: (source: string, destination: string, withFolder = false) =>
    api<{ path: string; files: number; rewritten: number; folder?: string | null }>('/api/move', {
      method: 'POST',
      body: withFolder ? { source, destination, with_folder: true } : { source, destination },
    }),
  /** The folder named after the note in the attachment folder beside it, if there is one (renamed along on request). */
  noteFolder: (path: string) => api<{ folder: string | null }>('/api/files/note-folder', { query: { path } }),
  /** A space gets another name; links naming it in front follow (block Y2). */
  renameSpace: (space: string, name: string) =>
    api<{ path: string; files: number; rewritten: number }>(`/api/spaces/${encodeURIComponent(space)}/rename`, { method: 'POST', body: { name } }),
  links: (path: string) => api<Links>('/api/links', { query: { path } }),
  search: (q: string, space?: string) => api<Hit[]>('/api/search', { query: { q, space, limit: 30 } }),
  lock: (path: string) => api<Lock>('/api/locks', { method: 'POST', body: { path } }),
  unlock: (path: string, keepalive = false) => api<void>('/api/locks', { method: 'DELETE', query: { path }, keepalive }),
  versions: (path: string) => api<VersionInfo[]>('/api/versions', { query: { path } }),
  version: (id: number) => api<{ id: number; path: string; content: string }>(`/api/versions/${id}`),
  restoreVersion: (id: number) => api<{ path: string }>(`/api/versions/${id}/restore`, { method: 'POST' }),
  trash: () => api<TrashEntry[]>('/api/trash'),
  restoreTrash: (id: string) => api<{ paths: string[] }>(`/api/trash/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  purgeTrash: (id: string) => api<{ files: number }>(`/api/trash/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  index: () => api<IndexState>('/api/index'),
  progress: () => api<IndexProgress>('/api/index/progress'),
  rescan: (confirmDeletions = false) =>
    api<unknown>('/api/index/scan', { method: 'POST', query: { confirm_deletions: confirmDeletions ? 'true' : undefined } }),
  report: (space: string) => api<Report>(`/api/spaces/${encodeURIComponent(space)}/report`),
  attachments: (space: string, unused = false, offset = 0) =>
    api<{ total: number; items: Attachment[] }>('/api/attachments', {
      query: { space, unused: unused ? 'true' : undefined, offset, limit: 200 },
    }),
  usage: () => api<Usage>('/api/attachments/usage'),
  /** Where a link written in `source` leads, before the note is saved: the server resolves it like a saved one. */
  resolve: (source: string, target: string, kind: 'wiki' | 'embed' | 'md' | 'md_embed') =>
    api<{ path: string | null; is_note: boolean }>('/api/resolve', { query: { source, target, kind } }),
  /** The same for many wiki links at once (at most 200): each target as written, to a path or null. */
  resolveMany: (source: string, targets: string[]) =>
    api<{ found: Record<string, string | null> }>('/api/resolve/many', { query: { source, target: targets, kind: 'wiki' } }),
  importVault: (file: File, name: string) => {
    const form = new FormData()
    form.set('file', file)
    form.set('name', name)
    return api<Report>('/api/import', { method: 'POST', form })
  },
}

/** A canvas (`.canvas`, JSON Canvas) with its state. `readonly`: shown, never saved (`problem` says why). */
export type CanvasData = {
  path: string
  content: string
  hash: string
  size: number
  modified: number
  readonly: boolean
  problem: string | null
  lock: Lock | null
  /** Where each card's path leads for whoever asks, from the vault's top; null: nowhere, or not for them. */
  cards: Record<string, string | null>
  /** Cards in a space whoever asks may not read: shown locked. */
  locked: string[]
}

export const canvasApi = {
  read: (path: string) => api<CanvasData>('/api/canvas', { query: { path } }),
  state: (path: string) => api<{ hash: string; modified: number; lock: Lock | null }>('/api/canvas/state', { query: { path } }),
  save: (path: string, content: string, baseHash: string, keepalive = false) =>
    api<Saved>('/api/canvas', { method: 'PUT', body: { path, content, base_hash: baseHash }, keepalive: keepalive && content.length < 60_000 }),
  /** The canvases a note, file or folder lies on (those the asker may read), for the warning before the trash. */
  lyingOn: (path: string) => api<{ count: number; paths: string[] }>('/api/canvases/on', { query: { path } }),
  /** `name` without `.canvas`; a name taken already gets a number. */
  create: (folder: string, name: string) => api<CanvasData>('/api/canvases', { method: 'POST', body: { folder, name } }),
}

/**
 * A drawing (an `.svg` with its strokes in it) with its state. `ink` is null for any other SVG (`problem`
 * `not_ink`): that stays a picture to download. `readonly`: shown, never saved (`problem` says why).
 */
export type InkData = {
  path: string
  ink: Record<string, unknown> | null
  hash: string
  size: number
  modified: number
  readonly: boolean
  problem: string | null
  lock: Lock | null
}

export const inkApi = {
  read: (path: string) => api<InkData>('/api/ink', { query: { path } }),
  state: (path: string) => api<{ hash: string; modified: number; lock: Lock | null }>('/api/ink/state', { query: { path } }),
  /**
   * The drawing as it came, with the strokes, background and view of now (fields not known here go back as they
   * came). `length`: its size as text, for `keepalive` (browsers take only small bodies with it).
   */
  save: (path: string, ink: Record<string, unknown>, baseHash: string, keepalive = false, length = 0) =>
    api<Saved>('/api/ink', { method: 'PUT', body: { path, ink, base_hash: baseHash }, keepalive: keepalive && length < 60_000 }),
  /** A new, empty drawing in the note's attachment folder; `embed` is the text that shows it in the note. */
  create: (note: string) => api<{ path: string; embed: string }>('/api/inks', { method: 'POST', body: { note } }),
}

// --- Accounts, rights, invitations -----------------------------------------------------------------------------------

export type Account = {
  id: number
  name: string
  /** How others see the account; empty shows the name. */
  display_name: string
  /** The running version, and the one whose "What's new" the account has read (block X3). */
  version: string
  whats_new_seen: string
  role: 'operator' | 'member'
  sign_in: 'password' | 'oidc'
  /** The address that counts (it is mailed; it never finds an account at a sign-in through a provider). */
  email: string
  /** Where it came from; empty without one. */
  email_source: '' | 'own' | 'operator' | 'invite' | 'provider'
  /** An address entered in the profile that waits for its link to be opened; empty when none waits. */
  email_pending: string
  /** The provider's address, offered when it differs from the own one (linked accounts with a password). */
  provider_email: string
  /** The provider whose address is offered, as on its button (konten 0.3.4). */
  provider_email_from?: string
  language: string
  two_factor: boolean
  /** Recovery codes left, of any second factor (the app or a passkey alone, konten 1.4.0). */
  two_factor_recovery_left: number
  /** How many passkeys the account has (konten 1.4.0). */
  passkeys?: number
  /** The module's state of the second factor (`factor.state`): none, required, active, passkey. */
  factor_state?: string
  /** NEXLORE_SECOND_FACTOR_OFF holds: no second factor is asked of anybody. */
  second_factor_off?: boolean
  /** When the password was set last (konten 0.3.10); null when nexlore does not know. */
  password_changed_at?: string | null
  /** The password was set through the operator's reset link; the page says so until it is put away. */
  password_reset_notice?: boolean
  /** The address counts (signing in, a forgotten password); proven by a link; a new one waiting for its link (the
   * same as `email_pending`); the username before the last change. */
  email_confirmed?: boolean
  email_proven?: boolean
  pending_email?: string
  former_name?: string
  /** A mail when a browser signs in for the first time (on from the start). */
  new_sign_in_mail?: boolean
  /** A password set through a link: the page lists what still has access, until put away. */
  new_password_origin?: string
  created_at: string
  last_seen_at: string | null
  /** When the profile picture was set (it makes its address new), or null without one. */
  avatar: string | null
}
/** `second_factor_setup_required`: the operator requires a second factor this account has not set up yet. */
export type Me = Account & {
  shares_allowed: boolean
  mail: boolean
  /** Why the profile cannot send a confirmation now (`mail_off`, `public_url_missing`), empty when it can. */
  email_confirm?: string
  second_factor_setup_required: boolean
  /** Keys, tokens and the calendar address of this account stay dead until it sets up a second factor (the operator
   * requires one): they have no session, so the spared session of a provider does not count for them. */
  keys_need_second_factor?: boolean
  /** The editor offers AI: the operator allows it and the account switched its own service on. */
  ai_ready?: boolean
  /** The operator allows AI at all: Frag Lore stands in the header, and says what is missing when not ready. */
  ai_allowed?: boolean
  /** The operator switched Frag Lore on (above AI in notes). */
  lore_allowed?: boolean
  /** Frag Lore shows: switched on, and an AI service ready for this account. */
  lore?: boolean
  /** Pasted links get the page's title (the operator allows asking the pages). */
  link_titles?: boolean
  appearance?: Appearance
  /** The colours of the chosen theme; null: nexlore's own. */
  theme_colours?: Colours | null
  /** The own CSS snippets in force (empty unless the operator allows own CSS). */
  own_css?: string[]
  /** The shortest new password the server takes. */
  min_password?: number
  /** Since konten E49: a public https address (or the page on localhost), so that a passkey can be added. */
  passkeys_can_add?: boolean
}
/** A provider an account is linked to, as a mark in the operator's account list. */
export type LinkedProvider = { id: number; slug: string; label: string }
export type AdminAccount = Account & {
  spaces: number
  locked: boolean
  providers: LinkedProvider[]
  /** The address is held by another account too (left by an older version): it signs nobody in. */
  email_duplicate?: boolean
  /** Passkeys of the account (a second factor too, since konten 0.3.2). */
  passkeys?: number
  has_password?: boolean
  blocked?: boolean
  blocked_at?: string | null
  /** Bytes of the files the account uploaded. */
  storage_used?: number
  /** Deleted with 30 days to bring it back (konten 1.1.0), and when it goes for good. */
  deleted?: boolean
  deleted_at?: string | null
  purge_at?: string | null
  /** How many bytes it may upload; null: no limit. */
  storage_limit?: number | null
  /** It may use AI in its notes (while the operator's main switch is on). */
  ai_allowed?: boolean
}
/** What deleting an account takes away: its rights in so many spaces, and the spaces where it was alone (they become
 * the operator's). */
export type AccountImpact = { spaces: number; alone: string[] }
/** The operator's dialog "Reset the second factor": what the account has. */
export type FactorResetOverview = {
  authenticator: boolean
  recovery_codes: number
  passkeys: { uid: string; name: string }[]
  devices: { uid: string; label: string }[]
}
export type SetupState = { needs_setup: boolean; signed_in: boolean; version: string; min_password: number }
/** A button of the sign-in page: an active provider (the shared sign-in module, vendor/nexoidc). */
export type ProviderButton = { slug: string; label: string }
export type Methods = {
  password: boolean
  providers: ProviderButton[]
  /** "Sign in with a passkey" (the operator's switch). */
  passkeys?: boolean
  /** "Forgot your password?" by mail (a mail server, the public address, signing in by password). */
  forgot_mail?: boolean
}
/** An active provider for the box "Sign-in providers": whether the own account is linked to it, and how the account
 * proves itself before it links it (the shared sign-in module, `linking.overview`). */
export type MyProvider = MyOidcProvider
export type Member = { name: string; role: Role; you: boolean }
export type Invite = {
  id: number
  role: string
  email: string
  /** What the inviting one gave as the display name (empty for invitations of 1.16.0). */
  display_name?: string
  by: string | null
  created_at: string
  expires_at: string
  /** Run out, but not withdrawn yet: the list keeps it, marked (konten 0.3.10). */
  expired?: boolean
}
export type NewInvite = Invite & { link: string; sent: boolean }
export type Members = { space: string; members: Member[]; invites: Invite[]; role: Role | null }
export type InviteOffer = {
  space: string | null
  role: Role | null
  min_password: number
  signed_in_as: string | null
  /** The fields as the page fills them: the invitation's display name and address, a username suggested from it. */
  display_name?: string
  email?: string
  name?: string
  /** Signing in by password is on (else only the providers make an account). */
  password?: boolean
  /** Who invited, by the name shown. */
  by?: string | null
}
/** A browser or a paired device in "Signed-in devices". */
export type SessionEntry = {
  uid: string
  kind: string
  label: string
  address: string
  created_at: string
  last_seen_at: string | null
  current: boolean
  device: boolean
}
/** What still has access after a password set through a link: devices, API tokens, passkeys. */
export type AccessEntry = { id: string; kind: string; label: string; last_used_at: string | null }
/** A passkey of the own account. */
export type PasskeyEntry = { uid: string; name: string; created_at: string; last_used_at: string | null }
export type AdminSpace = { id: number; name: string; members: number; managers: string[]; role: Role | null }

export type About = { version: string; license: string; repo_url: string; releases_url: string; project_url: string }
export type Updates = {
  update_check: boolean
  checked: boolean
  latest: string | null
  newer: boolean
  checked_at: string | null
  release_url: string | null
}

/** About nexlore and whether a newer one is out (block X2); switching and asking now are the operator's. */
export const aboutApi = {
  about: () => api<About>('/api/about'),
  updates: () => api<Updates>('/api/about/updates'),
  check: () => api<Updates>('/api/about/updates/check', { method: 'POST' }),
  setCheck: (on: boolean) => api<Updates>('/api/about/updates', { method: 'PUT', body: { update_check: on } }),
}

export const authApi = {
  setupState: () => api<SetupState>('/api/setup'),
  setup: (body: { display_name: string; name: string; email: string; password: string; password_confirm: string; code: string; language: string; update_check?: boolean }) =>
    api<Account>('/api/setup', { method: 'POST', body }),
  methods: () => api<Methods>('/api/auth/methods'),
  /** Signed in, or `second_factor`: the password was right, the code from the app (or a passkey) comes next. */
  login: (name: string, password: string, remember = true) =>
    api<Account | { second_factor: true; passkey?: boolean; code?: boolean }>('/api/auth/login', { method: 'POST', body: { name, password, remember } }),
  /** "Forgot your password?": the same answer whatever was typed. */
  forgot: (name: string) => api<{ sent: boolean }>('/api/auth/forgot', { method: 'POST', body: { name } }),
  logout: () => api<void>('/api/auth/logout', { method: 'POST' }),
  logoutEverywhere: () => api<void>('/api/auth/logout-all', { method: 'POST' }),
  me: () => api<Me>('/api/auth/me'),
  changePassword: (current: string, next: string, confirm: string) =>
    api<void>('/api/auth/password', { method: 'PUT', body: { current, new: next, password_confirm: confirm } }),
  setLanguage: (language: string) => api<Account>('/api/me/language', { method: 'PUT', body: { language } }),
  /** Display name, username and address with one button (the shared account module): a new username or address
   * with the own password. With a mail server a new address waits for its link (`pending_email`). */
  profile: (change: { display_name?: string; email?: string; name?: string; password?: string }) =>
    api<Account>('/api/me/profile', { method: 'PUT', body: change }),
  resendEmail: () => api<Account>('/api/me/email/resend', { method: 'POST' }),
  withdrawEmail: () => api<Account>('/api/me/email/pending', { method: 'DELETE' }),
  takeProviderEmail: (password = '') => api<Account>('/api/me/email/provider', { method: 'POST', body: { password } }),
  declineProviderEmail: () => api<Account>('/api/me/email/provider', { method: 'DELETE' }),
  newSignInMail: (on: boolean) => api<Account>('/api/me/new-sign-in-mail', { method: 'PUT', body: { on } }),
  sessions: () => api<SessionEntry[]>('/api/auth/sessions'),
  endSession: (uid: string) => api<void>(`/api/auth/sessions/${encodeURIComponent(uid)}`, { method: 'DELETE' }),
  access: () => api<{ origin: string; access: AccessEntry[] }>('/api/auth/access'),
  disconnectAll: () => api<{ disconnected: number }>('/api/auth/access/disconnect', { method: 'POST' }),
  accessSeen: () => api<Account>('/api/auth/access/seen', { method: 'POST' }),
  resetNoticeSeen: () => api<Account>('/api/me/password-reset-notice/seen', { method: 'POST' }),
  setAppearance: (changes: Partial<Appearance>) => api<Appearance>('/api/me/appearance', { method: 'PUT', body: changes }),
  myProviders: () => api<MyProvider[]>('/api/oidc/me'),
  linkStart: (slug: string, password: string) =>
    api<{ url: string }>(`/api/oidc/${encodeURIComponent(slug)}/link`, { method: 'POST', body: { password } }),
  unlink: (slug: string) => api<void>(`/api/oidc/${encodeURIComponent(slug)}/link`, { method: 'DELETE' }),
  /** The picture itself as the body; the server draws a small square of it anew. */
  setAvatar: async (file: Blob): Promise<Account> => {
    const response = await fetch('/api/auth/avatar', {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/octet-stream', 'X-Nexlore-Client': tabId() },
      body: file,
    })
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      const found = data?.detail
      throw new ApiError(response.status, typeof found?.code === 'string' ? found.code : response.status === 413 ? 'too_large' : 'internal_error', found ?? {})
    }
    return data as Account
  },
  removeAvatar: () => api<Account>('/api/auth/avatar', { method: 'DELETE' }),

  members: (space: string) => api<Members>(`/api/spaces/${encodeURIComponent(space)}/members`),
  /** A member's right changes; any other name gets an invitation (``invited``), known or not. */
  setMember: (space: string, name: string, role: Role) =>
    api<Member & { invited?: boolean }>(`/api/spaces/${encodeURIComponent(space)}/members/${encodeURIComponent(name)}`, { method: 'PUT', body: { role } }),
  removeMember: (space: string, name: string) =>
    api<void>(`/api/spaces/${encodeURIComponent(space)}/members/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  /** ``language``: the page's, for the mail to somebody without an account when the inviter chose none (konten 1.2.0). */
  inviteToSpace: (space: string, role: Role, days: number, email = '', send = false, displayName = '', language = '') =>
    api<NewInvite>(`/api/spaces/${encodeURIComponent(space)}/invites`, { method: 'POST', body: { role, days, email, send, display_name: displayName, language } }),
  invite: (days: number, email = '', send = false, displayName = '', language = '') =>
    api<NewInvite>('/api/invites', { method: 'POST', body: { days, email, send, display_name: displayName, language } }),
  invites: () => api<Invite[]>('/api/invites'),
  withdrawInvite: (id: number) => api<void>(`/api/invites/${id}`, { method: 'DELETE' }),
  offer: (token: string) => api<InviteOffer>(`/api/invite/${encodeURIComponent(token)}`),
  accept: (token: string, body: { display_name: string; name: string; email: string; password: string; password_confirm: string }) =>
    api<Account>(`/api/invite/${encodeURIComponent(token)}`, { method: 'POST', body }),
  join: (token: string) => api<{ space: string | null }>(`/api/invite/${encodeURIComponent(token)}/join`, { method: 'POST' }),
  deleteSpace: (space: string) => api<{ files: number }>('/api/files', { method: 'DELETE', query: { path: space } }),
}

/** A confirmation link for a new address, opened without an account (the old links of 1.16.0 too). */
export const emailLinkApi = {
  offer: (token: string) => api<{ email: string }>(`/api/email/${encodeURIComponent(token)}`),
  confirm: (token: string) => api<{ email: string }>(`/api/email/${encodeURIComponent(token)}`, { method: 'POST' }),
}

/** Passkeys: sign in with one, add and remove the own (the browser's WebAuthn in `vendor/nexkonten/webauthn`). */
export const passkeysApi = {
  list: () => api<PasskeyEntry[]>('/api/auth/passkeys'),
  beginAdd: (password: string) =>
    api<{ token: string; options: Record<string, unknown> }>('/api/auth/passkeys/begin', { method: 'POST', body: { password } }),
  finishAdd: (token: string, credential: unknown, name: string) =>
    // `recovery_codes`: the account's first codes, brought by its first second factor (konten 1.4.0); null: the old stay.
    api<PasskeyEntry & { recovery_codes?: string[] | null }>('/api/auth/passkeys/finish', { method: 'POST', body: { token, credential, name } }),
  remove: (uid: string, password: string) =>
    api<Account>(`/api/auth/passkeys/${encodeURIComponent(uid)}`, { method: 'DELETE', body: { password } }),
  beginSignIn: () => api<{ token: string; options: Record<string, unknown> }>('/api/auth/passkey/begin', { method: 'POST' }),
  finishSignIn: (token: string, credential: unknown) =>
    api<Me>('/api/auth/passkey/finish', { method: 'POST', body: { token, credential } }),
}

/** A link for a new password (the person's own, the operator's or the server's), opened without an account. */
export const resetApi = {
  offer: (token: string) =>
    api<{ name: string; username?: string; min_password: number; expires_at: string }>(`/api/reset/${encodeURIComponent(token)}`),
  use: (token: string, password: string, confirm: string) =>
    api<void>(`/api/reset/${encodeURIComponent(token)}`, { method: 'POST', body: { password, password_confirm: confirm } }),
}

export type TotpEnrolment = { secret: string; uri: string; qr_svg: string; expires_at?: string | null }

export const totpApi = {
  begin: () => api<TotpEnrolment>('/api/auth/totp/begin', { method: 'POST' }),
  /** The authenticator that waits for its first code, once more (after a reload). */
  waiting: () => api<{ waiting: boolean } & Partial<TotpEnrolment>>('/api/auth/totp/setup'),
  confirm: (code: string, password: string) =>
    api<{ recovery_codes: string[]; account: Account }>('/api/auth/totp/confirm', { method: 'POST', body: { code, password } }),
  disable: (password: string) => api<Account>('/api/auth/totp/disable', { method: 'POST', body: { password } }),
  recovery: (password: string) =>
    api<{ recovery_codes: string[]; account: Account }>('/api/auth/totp/recovery', { method: 'POST', body: { password } }),
  /** The second step of a sign-in: a code from the app or a recovery code. */
  code: (code: string) => api<Account>('/api/auth/login/totp', { method: 'POST', body: { code } }),
  cancel: () => api<void>('/api/auth/login/totp/cancel', { method: 'POST' }),
}

/** The calls the module's boxes of "Sign-in and security" use (konten 1.4.0, `SecurityBoxes`); the routes stay these. */
export const securityCalls: SecurityCalls = {
  totpWaiting: () =>
    totpApi.waiting().then((held) => (held.waiting && held.secret && held.qr_svg ? { secret: held.secret, qr_svg: held.qr_svg, uri: held.uri, expires_at: held.expires_at } : null)),
  totpBegin: () => totpApi.begin(),
  totpConfirm: (code, password) => totpApi.confirm(code, password),
  totpDisable: (password) => totpApi.disable(password),
  recoveryCodes: (password) => totpApi.recovery(password),
  passkeys: () => passkeysApi.list(),
  passkeyBegin: (password) => passkeysApi.beginAdd(password),
  passkeyFinish: (step, credential, name) => passkeysApi.finishAdd(step.token ?? '', credential, name),
  passkeyRemove: (uid, password) => passkeysApi.remove(uid, password),
  sessions: () => authApi.sessions(),
  endSession: (uid) => authApi.endSession(uid),
  access: () => authApi.access().then((answer) => answer.access),
  disconnectAll: () => authApi.disconnectAll(),
  accessSeen: () => authApi.accessSeen(),
}

// --- The operator ---------------------------------------------------------------------------------------------------

export type ServerSettings = {
  public_url: string
  password_login: boolean
  two_factor_required: boolean
  shares_allowed: boolean
  backup_schedule: 'off' | 'daily' | 'weekly'
  backup_keep: number
  smtp_host: string
  smtp_port: number
  smtp_security: 'starttls' | 'tls' | 'none'
  smtp_user: string
  smtp_password_set: boolean
  smtp_from: string
  /** The name system mail goes out under ("" for nexlore), and the last result (the shared post module). */
  smtp_sender_name?: string
  mail_last_ok_at?: string
  mail_last_error?: string
  mail_last_error_at?: string
  /** Passkeys may be added and used to sign in (on from the start). */
  passkeys_allowed?: boolean
  mcp_allowed: boolean
  mcp_max_level: McpLevel
  mcp_oauth_allowed: boolean
  api_tokens_allowed: boolean
  app_pairing_allowed: boolean
  plugin_upload_allowed: boolean
  ai_allowed: boolean
  ai_private_hosts: string
  ai_mode: AiMode
  ai_per_minute: number
  lore_allowed: boolean
  custom_css_allowed: boolean
  calendar_feed_allowed: boolean
  link_titles_allowed: boolean
  /** Other nex apps may be asked at an address in the own network (the shared module verbinden). */
  connections_local_network: boolean
}
export type ServerSettingsChange = Partial<Omit<ServerSettings, 'smtp_password_set'>> & {
  smtp_password?: string
  /** The operator said yes to the question that came back as 409 `public_url_change` (module 1.0.10). */
  confirm_address?: boolean
}
export type FileSettings = { attachment_folder: string; upload_max_mb: number; quota_mb: number; strip_location: boolean; pasted_name: string; uploaded_name: string }
/** Saving with a new folder name may rename the folders already there: how many it did, and which it left. */
export type FileSettingsSaved = FileSettings & { renamed: number; left: string[] }
/** An entry of the provider list as the operator sees it: never the secret, only whether one is stored. */
export type OidcProvider = {
  id: number
  slug: string
  label: string
  issuer: string
  client_id: string
  has_secret: boolean
  scopes: string
  enabled: boolean
  auto_create: boolean
  trusts_second_factor: boolean
  /** "" by hand, "authentik" through the button, anything else counts as by hand. */
  managed: string
  position: number
  redirect_uri: string
  links: number
  editable: boolean
}
/** The provider form. `slug` counts only when adding; an empty `client_secret` keeps the stored one. */
export type OidcProviderForm = {
  label: string
  slug?: string
  issuer: string
  client_id: string
  client_secret: string
  scopes: string
  enabled: boolean
  auto_create: boolean
  trusts_second_factor: boolean
}
export type OidcImpact = { issuer_change: number; count: number; only: number; only_names: string[] }
export type AuthentikStep = { key: string; ok: boolean; detail: string; reason?: string; status?: number }
export type AuthentikResult = {
  ok: boolean
  steps: AuthentikStep[]
  client_id: string
  issuer: string
  provider_id: number | null
  links_dropped: number
  /** With the reason `issuer_change`: how many accounts would have to link again. */
  count?: number
  /** The public address this run stored (the browser's own, confirmed); empty when the app had one already. */
  public_url?: string
  /** With the reason `public_url_needed`: what the card shows about the address. */
  address?: AuthentikAddress | null
}
/** The password for an upload rides in a header, as base64 of its UTF-8: a header carries no umlauts. */
export function passwordHeader(password: string): string {
  let bytes = ''
  for (const byte of new TextEncoder().encode(password)) bytes += String.fromCharCode(byte)
  return btoa(bytes)
}
export type AddedLanguage = { code: string; name: string; keys: number }

// --- Favorites (services/favorites.py) -------------------------------------------------------------------------------

/** A note, folder or file by its path; a heading (`Note.md#Heading`, `note` is the note); a search (`?words`). */
export type Favorite = { path: string; kind: 'note' | 'folder' | 'file' | 'heading' | 'search'; title: string; note?: string; section: string }

export const linkTitleApi = {
  title: (url: string) => api<{ title: string | null }>('/api/link-title', { query: { url } }),
}

export const favoritesApi = {
  list: () => api<Favorite[]>('/api/favorites'),
  set: (path: string, on: boolean, section?: string) => api<void>('/api/favorites', { method: 'PUT', body: { path, on, section } }),
}

// --- New since the last visit and proposals (routers/news.py, routers/proposals.py) --------------------------------

export type NewNote = { path: string; title: string; changed_at: string; author: string }
/** An open thread where somebody named the account with `@name` since it last opened the note. */
export type NewsMention = { thread: number; path: string; title: string; author: string; at: string; excerpt: string }
export type Proposal = {
  id: number; path: string; title: string; by: string; message: string; status: 'open' | 'taken' | 'declined' | 'copied'
  created_at: string; decided_at: string | null; decided_by: string | null; content: string | null
  /** Written by Lore for the person who asked (`routers/lore.py`). */
  lore?: boolean
}

/** A space shared with the account, an invitation of before, or a change the operator made in a space (routers/members.py). */
export type SpaceNotice = {
  id: number
  kind:
    | 'invite'
    | 'shared'
    | 'operator_added'
    | 'operator_role'
    | 'operator_removed'
    | 'operator_email'
    | 'operator_email_removed'
    | 'operator_unlinked'
  space: string
  role: string
  actor: string
  subject: string
  created_at: string
}

export const noticesApi = {
  list: () => api<SpaceNotice[]>('/api/notices'),
  accept: (id: number) => api<{ space: string }>(`/api/notices/${id}/accept`, { method: 'POST' }),
  /** Declines an invitation, or marks a notice seen. */
  decline: (id: number) => api<void>(`/api/notices/${id}/decline`, { method: 'POST' }),
  /** Leaves the space a notice ``shared`` is about (1.20.0, the rules of the shared module teilen). */
  leave: (id: number) => api<{ space: string }>(`/api/notices/${id}/leave`, { method: 'POST' }),
}

export const newsApi = {
  list: () => api<{ count: number; notes: NewNote[]; mentions: NewsMention[] }>('/api/news'),
  seenAll: () => api<void>('/api/news/seen', { method: 'POST' }),
}

export const proposalsApi = {
  propose: (path: string, content: string, baseHash: string, message: string) =>
    api<Proposal>('/api/proposals', { method: 'POST', body: { path, content, base_hash: baseHash, message } }),
  forNote: (path: string) => api<Proposal[]>('/api/proposals/note', { query: { path } }),
  overview: () => api<{ waiting: Proposal[]; mine: Proposal[] }>('/api/proposals'),
  take: (id: number) => api<{ path: string; conflict: string | null; reason?: 'changed' | 'locked' | 'not_utf8' | null }>(`/api/proposals/${id}/take`, { method: 'POST' }),
  decline: (id: number) => api<void>(`/api/proposals/${id}/decline`, { method: 'POST' }),
  withdraw: (id: number) => api<void>(`/api/proposals/${id}`, { method: 'DELETE' }),
}

// --- Views over notes, as Obsidian's Bases (routers/bases.py) -----------------------------------------------------

export type BaseRow = { path: string; title: string; cells: Record<string, unknown> }
export type BaseAnswer = {
  views: { name: string; type: string }[]
  view: number
  kind: 'table' | 'cards' | 'list' | 'board'
  name: string
  columns: { key: string; label: string }[]
  group: string | null
  image: string | null
  groups: { value: string | null; rows: BaseRow[] }[]
  total: number
  problems: { code: string; values: Record<string, string | number>; text: string }[]
  /** For a .base file: its text and state, to edit it. */
  text?: string
  hash?: string
}

export const basesApi = {
  view: (path: string, view = 0) => api<BaseAnswer>('/api/bases/view', { query: { path, view } }),
  block: (source: string, text: string, view = 0) => api<BaseAnswer>('/api/bases/block', { method: 'POST', body: { source, text, view } }),
  cell: (path: string, key: string, value: unknown) => api<{ path: string; conflict: string | null }>('/api/bases/cell', { method: 'PUT', body: { path, key, value } }),
  create: (folder: string, name: string) => api<{ path: string }>('/api/bases', { method: 'POST', body: { folder, name } }),
  save: (path: string, text: string, baseHash: string) => api<{ path: string; hash: string }>('/api/bases/file', { method: 'PUT', body: { path, text, base_hash: baseHash } }),
}

// --- The search page (routers/search.py) -------------------------------------------------------------------------

export type SearchPage = { notes: { path: string; title: string; lines: { line: number; text: string }[] }[]; more: boolean; ms: number }

export const searchApi = {
  notes: (q: string, offset = 0) => api<SearchPage>('/api/search/notes', { query: { q, offset, limit: 30 } }),
}

// --- Colour themes and own CSS (routers/themes.py) -----------------------------------------------------------------

export type ThemeRow = { ref: string; id: number; name: string; colours: Colours; shared: boolean; weak: Weak[]; owner?: string }
export type ThemeList = { built_in: { ref: string; colours: Colours }[]; mine: ThemeRow[]; shared: ThemeRow[] }
export type Snippet = { id: number; name: string; css: string; enabled: boolean }

export const themesApi = {
  list: () => api<ThemeList>('/api/themes'),
  one: (ref: string) => api<{ ref: string; colours: Colours }>(`/api/themes/${encodeURIComponent(ref)}`),
  create: (name: string, colours: Colours, shared = false) => api<ThemeRow>('/api/themes', { method: 'POST', body: { name, colours, shared } }),
  change: (id: number, changes: { name?: string; colours?: Colours; shared?: boolean }) => api<ThemeRow>(`/api/themes/${id}`, { method: 'PUT', body: changes }),
  remove: (id: number) => api<void>(`/api/themes/${id}`, { method: 'DELETE' }),
}

export const cssApi = {
  list: () => api<{ allowed: boolean; snippets: Snippet[] }>('/api/css-snippets'),
  create: (name: string, css: string, enabled = true) => api<Snippet>('/api/css-snippets', { method: 'POST', body: { name, css, enabled } }),
  change: (id: number, changes: Partial<Omit<Snippet, 'id'>>) => api<Snippet>(`/api/css-snippets/${id}`, { method: 'PUT', body: changes }),
  remove: (id: number) => api<void>(`/api/css-snippets/${id}`, { method: 'DELETE' }),
}

// --- Tags and the notes opened last (routers/vault.py, routers/recent.py) --------------------------------------------

export type TagCount = { tag: string; count: number }
export type NoteRef = { path: string; title: string }
export type TagRenamed = { changed: number; locked: number; read_only: number }

export const tagsApi = {
  list: () => api<TagCount[]>('/api/tags'),
  /** The notes with the tag or one below it; `exact`: with this tag itself only. */
  notes: (tag: string, exact = false) => api<NoteRef[]>('/api/tags/notes', { query: exact ? { tag, exact: 'true' } : { tag } }),
  rename: (old: string, name: string) => api<TagRenamed>('/api/tags/rename', { method: 'POST', body: { old, new: name } }),
}

export type NoteNews = { author: string; changed_at: string; since_version: number | null }

export const recentApi = {
  /** The note was opened: what others changed since the last time (null: nothing), and it counts as seen now. */
  opened: (path: string) => api<{ news: NoteNews | null }>('/api/recent', { method: 'POST', body: { path } }),
  list: (limit = 10) => api<NoteRef[]>('/api/recent', { query: { limit } }),
}

// --- AI in notes, with the account's own service (services/ai.py) ----------------------------------------------------

export type AiTask = 'spelling' | 'rewrite' | 'translate' | 'summarize' | 'write'
export type AiAccess = { active: boolean; url: string; model: string; key_set: boolean }
/** Who brings the service: each account its own, or the operator one for all (Frag Lore, 05.10.2026). */
export type AiMode = 'own' | 'shared'
export type AiState = {
  allowed: boolean
  ready: boolean
  mode: AiMode
  access: AiAccess
  /** The operator's service as a member sees it: its model, never its address or key. */
  shared: { model: string; complete: boolean }
  tones: string[]
  /** How long conversations with Lore stay after their last question; 0: until removed. */
  keep_days: number
}
export type AiShared = {
  url: string
  model: string
  key_set: boolean
  complete: boolean
  /** The model that turns notes into vectors (finding them by meaning); empty: by their words only. */
  embed_model: string
  meaning: { done: number; total: number }
  meaning_on: boolean
}
export type AiModel = { id: string; name: string }
export type AiEvent = {
  id: number
  at: string
  model: string
  task: AiTask
  target: string
  tokens_in: number
  tokens_out: number
  error: string
  /** The request as it went out; shown as text, never rendered. */
  body: unknown
}

export const aiApi = {
  state: () => api<AiState>('/api/ai'),
  save: (change: Partial<{ active: boolean; url: string; model: string; key: string }>) => api<AiState>('/api/ai', { method: 'PUT', body: change }),
  models: (url?: string, key?: string) => api<AiModel[]>('/api/ai/models', { method: 'POST', body: { url, key } }),
  run: (task: AiTask, text: string, target = '', instruction = '') =>
    api<{ text: string }>('/api/ai/run', { method: 'POST', body: { task, text, target, instruction } }),
  events: () => api<AiEvent[]>('/api/ai/events'),
  /** The operator's service for all (operator only). */
  shared: () => api<AiShared>('/api/ai/shared'),
  saveShared: (change: Partial<{ url: string; model: string; key: string; embed_model: string }>) => api<AiShared>('/api/ai/shared', { method: 'PUT', body: change }),
  sharedModels: (url?: string, key?: string) => api<AiModel[]>('/api/ai/shared/models', { method: 'POST', body: { url, key } }),
  clear: () => api<{ removed: number }>('/api/ai/events', { method: 'DELETE' }),
}

// --- Frag Lore (services/lore.py): questions about the own notes, answered from them --------------------------------

export type LoreSource = { n: number; path: string; title: string; heading: string; excerpt: string }
/** How Lore searched: in how many spaces (and which), for which words, which notes it read. */
export type LoreStep = { tool: 'search'; words: string; found: number } | { tool: 'read'; n: number }
export type LoreTrace = {
  spaces: number
  space_names: string[]
  words: string[]
  read: string[]
  steps?: LoreStep[]
  /** Found by their meaning, not their words (one service for all with a model for it). */
  meant?: string[]
}
export type SimilarNote = { path: string; title: string; score: number }
export type LoreMessage = {
  id: number
  role: 'user' | 'assistant'
  at: string
  text: string
  sources: LoreSource[]
  trace: LoreTrace | null
  error: string
}
export type LoreConversation = { id: number; title: string; note: string | null; messages: LoreMessage[] }
export type LoreListed = { id: number; title: string; updated_at: string; note: boolean }
export type LoreAsk = { question: string; conversation?: number; spaces?: number[]; note?: string }
export type LoreEvent =
  | { name: 'start'; data: { conversation: number; sources: LoreSource[]; trace: LoreTrace } }
  | { name: 'delta'; data: { t: string } }
  /** Lore looked further (a model with tools): the sources as they are now, and the way it went. */
  | { name: 'sources'; data: { sources: LoreSource[]; trace: LoreTrace } }
  | { name: 'done'; data: { conversation: number; message: number } }
  | { name: 'error'; data: { code: string; values: Record<string, unknown> } }

export const loreApi = {
  /** The own conversations, newest first; with a note: those about it. */
  list: (note?: string) => api<LoreListed[]>('/api/lore/conversations', { query: { note } }),
  get: (id: number) => api<LoreConversation>(`/api/lore/conversations/${id}`),
  remove: (id: number) => api<{ removed: number }>(`/api/lore/conversations/${id}`, { method: 'DELETE' }),
  removeAll: () => api<{ removed: number }>('/api/lore/conversations', { method: 'DELETE' }),
  /** The notes nearest in meaning to a note; `on` false while finding by meaning is off. */
  similar: (path: string) => api<{ on: boolean; notes: SimilarNote[] }>('/api/lore/similar', { query: { path } }),
  /** An answer as a note of its own, with its sources as links; where the first source lies, if one may write there. */
  saveNote: (id: number, message: number) => api<{ path: string }>(`/api/lore/conversations/${id}/note`, { method: 'POST', body: { message } }),
  /** What an answer about a note says, as a proposal for that note: it waits there to be compared and taken over. */
  propose: (id: number, message: number, note?: string) => api<{ proposal: number; path: string }>(`/api/lore/conversations/${id}/propose`, { method: 'POST', body: { message, note } }),
}

export const adminApi = {
  settings: () => api<ServerSettings>('/api/settings'),
  saveSettings: (change: ServerSettingsChange) => api<ServerSettings>('/api/settings', { method: 'PUT', body: change }),
  /** The space with the guide, again, next to what is there ("nexlore 2" when "nexlore" is taken). */
  makeGuide: (language: string) => api<{ space: string }>('/api/settings/guide', { method: 'POST', body: { language } }),
  mailTest: (to: string) => api<void>('/api/settings/mail-test', { method: 'POST', body: { to } }),
  fileSettings: () => api<FileSettings>('/api/settings/files'),
  saveFileSettings: (values: FileSettings & { rename_existing?: boolean }) => api<FileSettingsSaved>('/api/settings/files', { method: 'PUT', body: values }),
  accounts: () => api<AdminAccount[]>('/api/accounts'),
  // The four acts on another account carry the operator's own password once more (empty for a provider account).
  deleteAccount: (id: number, current_password: string) =>
    api<void>(`/api/accounts/${id}`, { method: 'DELETE', body: { current_password } }),
  signOutAccount: (id: number) => api<void>(`/api/accounts/${id}/sign-out`, { method: 'POST' }),
  /** What a reset of the second factor would take away (the shared module's `factor.reset_overview`). */
  resetOverview: (id: number) => api<FactorResetOverview>(`/api/accounts/${id}/totp/reset`),
  resetSecondFactor: (id: number, current_password: string, disconnect_devices = true, remove_passkeys = true) =>
    api<Account>(`/api/accounts/${id}/totp/reset`, { method: 'POST', body: { current_password, disconnect_devices, remove_passkeys } }),
  setRole: (id: number, role: 'operator' | 'member', current_password: string) =>
    api<Account>(`/api/accounts/${id}/role`, { method: 'PUT', body: { role, current_password } }),
  /** What deleting takes away: numbers and the names of the spaces it was alone in, never contents. */
  impact: (id: number) => api<AccountImpact>(`/api/accounts/${id}/impact`),
  block: (id: number, current_password: string) => api<void>(`/api/accounts/${id}/block`, { method: 'POST', body: { current_password } }),
  unblock: (id: number, current_password: string) => api<void>(`/api/accounts/${id}/unblock`, { method: 'POST', body: { current_password } }),
  /** A deleted account back, while its 30 days run (konten 1.1.0). */
  restore: (id: number, current_password: string) =>
    api<AdminAccount>(`/api/accounts/${id}/restore`, { method: 'POST', body: { current_password } }),
  /** The account's storage limit in bytes; null removes it. */
  setStorageLimit: (id: number, limit: number | null, current_password: string) =>
    api<AdminAccount>(`/api/accounts/${id}/storage-limit`, { method: 'PUT', body: { limit, current_password } }),
  /** A right of nexlore for the account (``ai``), saved at once. */
  setRight: (id: number, right: string, allowed: boolean) =>
    api<AdminAccount>(`/api/accounts/${id}/right`, { method: 'PUT', body: { right, allowed } }),
  /** A one-time link with which the person sets a new password themselves; the operator never sets one. */
  resetLink: (id: number, days: number, current_password: string) =>
    api<{ link: string | null; sent?: boolean; expires_at: string }>(`/api/accounts/${id}/reset-link`, { method: 'POST', body: { days, current_password } }),
  /** Another username or display name; the address only taken away, never set (the operator's own password). */
  rename: (id: number, name: string, current_password: string) =>
    api<AdminAccount>(`/api/accounts/${id}/name`, { method: 'PUT', body: { name, current_password } }),
  displayName: (id: number, display_name: string, current_password: string) =>
    api<AdminAccount>(`/api/accounts/${id}/display-name`, { method: 'PUT', body: { display_name, current_password } }),
  removeEmail: (id: number, current_password: string) =>
    api<AdminAccount>(`/api/accounts/${id}/email`, { method: 'DELETE', body: { current_password } }),
  spaces: () => api<AdminSpace[]>('/api/admin/spaces'),
  shares: () => api<ShareInfo[]>('/api/admin/shares'),
  providers: () => api<OidcProvider[]>('/api/oidc/admin/providers'),
  addProvider: (form: OidcProviderForm) => api<OidcProvider>('/api/oidc/admin/providers', { method: 'POST', body: form }),
  saveProvider: (id: number, form: OidcProviderForm) =>
    api<OidcProvider & { dropped: number }>(`/api/oidc/admin/providers/${id}`, { method: 'PUT', body: form }),
  removeProvider: (id: number) => api<OidcImpact>(`/api/oidc/admin/providers/${id}`, { method: 'DELETE' }),
  providerImpact: (id: number, issuer = '') =>
    api<OidcImpact>(`/api/oidc/admin/providers/${id}/impact${issuer ? `?issuer=${encodeURIComponent(issuer)}` : ''}`),
  orderProviders: (ids: number[]) => api<ProviderButton[]>('/api/oidc/admin/providers/order', { method: 'PUT', body: { ids } }),
  /** Takes an account's link to a provider, with the operator's own password. */
  unlinkAccount: (accountId: number, providerId: number, current_password: string) =>
    api<void>(`/api/oidc/admin/accounts/${accountId}/links/${providerId}`, { method: 'DELETE', body: { current_password } }),
  /** `confirm_issuer_change`: the answer to the question the button stops at when another issuer takes the links. */
  authentik: (url: string, token: string, confirm_issuer_change = false, public_url = '') =>
    api<AuthentikResult>('/api/oidc/authentik/setup', {
      method: 'POST',
      body: { url, token, confirm_issuer_change, ...(public_url ? { public_url } : {}) },
    }),
  /** What the authentik card shows about the public address: the saved one, what the server sees, what authentik knows. */
  authentikAddress: () => api<AuthentikAddress>('/api/oidc/authentik/address'),
  /** "Use it only": saves the address; 409 `public_url_change` asks first (`count`, `address`, `hand`), `confirm` answers. */
  saveAuthentikAddress: (public_url: string, confirm = false) =>
    api<AuthentikAddress>('/api/oidc/authentik/address', { method: 'POST', body: { public_url, confirm } }),

  /** The JSON file itself as the body. */
  uploadLanguage: async (code: string, file: Blob): Promise<AddedLanguage> => {
    const response = await fetch(`/api/locales/${encodeURIComponent(code)}`, {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Nexlore-Client': tabId() },
      body: file,
    })
    const data = await response.json().catch(() => null)
    if (!response.ok) throw new ApiError(response.status, typeof data?.detail?.code === 'string' ? data.detail.code : 'internal_error')
    return data as AddedLanguage
  },
  removeLanguage: (code: string) => api<void>(`/api/locales/${encodeURIComponent(code)}`, { method: 'DELETE' }),
}

// --- Public pages ---------------------------------------------------------------------------------------------------

export type ShareInfo = {
  id: number
  path: string
  folder: boolean
  link: string
  by: string | null
  created_at: string
  expires_at: string | null
  password: boolean
}
export type PublicState = {
  folder: boolean
  name: string
  password: boolean
  unlocked: boolean
  expires_at: string | null
  notes?: { path: string; title: string }[]
}
export type PublicLink = { kind: string; target: string; note: string | null; file: number | null }
export type PublicPage = { path: string; title: string; content: string; links: PublicLink[] }

export const shareApi = {
  create: (path: string, days: number | null, password: string) =>
    api<ShareInfo>('/api/shares', { method: 'POST', body: { path, days, password } }),
  of: (path: string) => api<ShareInfo[]>('/api/shares', { query: { path } }),
  covers: (path: string) => api<{ count: number }>('/api/shares/covers', { query: { path } }),
  withdraw: (id: number) => api<void>(`/api/shares/${id}`, { method: 'DELETE' }),
  state: (token: string) => api<PublicState>(`/api/public/${encodeURIComponent(token)}`),
  unlock: (token: string, password: string) => api<void>(`/api/public/${encodeURIComponent(token)}/unlock`, { method: 'POST', body: { password } }),
  page: (token: string, path?: string) => api<PublicPage>(`/api/public/${encodeURIComponent(token)}/page`, { query: { path } }),
}

/** A file a public page uses. */
export function publicFileUrl(token: string, id: number, download = false): string {
  return `/api/public/${encodeURIComponent(token)}/file/${id}${download ? '?download=1' : ''}`
}

// --- The graph -------------------------------------------------------------------------------------------------------

export type Cloud = 'folders' | 'tags' | 'topics'
export type GroupKind = 'space' | 'folder' | 'tag' | 'untagged' | 'topic' | 'recent' | 'unsorted' | 'bucket' | 'unlinked' | 'range'
/** id, parent, kind, name, notes below, daily notes below, x, y, radius, colour (-1 grey), key, zoom level from which
 * its own notes are drawn (their tiles). */
export type GroupRow = [number, number | null, GroupKind, string, number, number, number, number, number, number, string, number]
export type Overview = {
  status: 'ready' | 'building'
  version: number
  built?: string | null
  changed?: string | null
  groups: GroupRow[]
  /** Links between the notes of two groups: group, group, how many. */
  links: [number, number, number][]
  manage: boolean
  open_from: number
  tile: number
  working: boolean
}
/** id, group, x, y, radius, daily (1/0), title, path. */
export type TileNote = [number, number, number, number, number, number, string, string]
export type Tiles = {
  tiles: { level: number; x: number; y: number; notes: TileNote[] }[]
  links: [number, number][]
  /** Ends of those links outside the tiles: id and group (a line to one ends at its closed circle). */
  others: [number, number][]
}
/** id, path, title, distance in links. */
export type LocalNode = [number, string, string, number]

export const graphApi = {
  overview: (space: string, cloud: Cloud) => api<Overview>('/api/graph/overview', { query: { space, cloud } }),
  tiles: (space: string, cloud: Cloud, tiles: string[]) => api<Tiles>('/api/graph/tiles', { query: { space, cloud, t: tiles } }),
  /** Link counts between groups of two spaces (links written as `[[Space/Note]]`), readable ones only. */
  across: (cloud: Cloud) => api<{ links: [number, number, number][] }>('/api/graph/across', { query: { cloud } }),
  locate: (path: string, cloud: Cloud) =>
    api<{ id: number; x: number; y: number; group: number; level: number }>('/api/graph/locate', { query: { path, cloud } }),
  local: (path: string, depth: number, limit = 150) =>
    api<{ nodes: LocalNode[]; links: [number, number][] }>('/api/graph/local', { query: { path, depth, limit } }),
  topics: (space: string) => api<{ status: string }>('/api/graph/topics', { method: 'POST', query: { space } }),
  /** Everything the atlas of one space is drawn from (`graph/atlas.ts`). */
  atlas: (space: string, cloud: Cloud) => api<AtlasData & { working?: boolean }>('/api/graph/atlas', { query: { space, cloud } }),
  /** Notes of every readable space, the inbox left out: the atlas's chooser. */
  atlasSpaces: () => api<{ counts: Record<string, number> }>('/api/graph/atlas/spaces'),
}

// --- Everyday use (M6): tasks, the calendar, daily notes, templates, the options of a space ---------------------

export type TaskStatus = 'open' | 'done' | 'cancelled'
/** The kinds of the Tasks plugin: the first three are open, `non_task` is never listed. */
export type TaskKind = 'todo' | 'in_progress' | 'on_hold' | 'done' | 'cancelled' | 'non_task'
export type TaskWhen = 'overdue' | 'today' | 'week' | 'later' | 'none'
export type TaskItem = {
  id: number
  path: string
  title: string
  line: number
  /** The line as written: ticking it off sends it back, so the server can tell whether it is still there. */
  raw: string
  status: TaskStatus
  /** The character between the brackets: `/` is "in progress" in the Tasks plugin, still open. */
  mark: string
  /** What the character means in the task's space (the Tasks plugin's settings there, or the space's own list). */
  kind: TaskKind
  /** Its name there; empty for nexlore's own characters, which the app names itself. */
  status_name: string
  text: string
  due: string | null
  scheduled: string | null
  start: string | null
  completed: string | null
  /** 0 lowest, 1 low, 2 none, 3 medium, 4 high, 5 highest. */
  priority: number
  recurrence: string | null
  tags: string[]
  /** The file as it was when listed; ticking off checks it. */
  file_hash?: string
}
export type TaskCounts = Record<'open' | 'done' | 'cancelled' | TaskWhen, number>
/** A character the listed tasks have, with how many and what it means; counted whatever character is chosen. */
export type TaskMark = { mark: string; kind: TaskKind; name: string; status: TaskStatus; count: number }
export type TaskList = { total: number; counts: TaskCounts; items: TaskItem[]; marks: TaskMark[] }
export type TaskQuery = {
  today: string
  status?: 'open' | 'done' | 'cancelled' | 'all'
  when?: TaskWhen
  on?: string
  start?: string
  end?: string
  space?: string
  tag?: string
  q?: string
  /** One character between the brackets: only tasks with it. */
  mark?: string
  offset?: number
  limit?: number
}
export type Toggled = {
  path: string; line: number; raw: string; hash: string; conflict: string | null; added: string | null
  /** A repetition the server does not read: ticked off, no next task. */
  recurrence_unknown?: boolean
}
export type CalendarDay = { daily: string[]; open: number; done: number; overdue: number }
export type SpaceOptions = { daily_folder: string; daily_template: string; template_folder: string; theme: string; daily_format: string; hide_attachments: boolean }
/** Daily notes a space's settings miss: where they are and how they are named. */
export type DailyGuess = { daily_folder: string; daily_format: string; count: number }
export type Template = { path: string; title: string }
/** One meaning of a character, and where it comes from: nexlore itself, the Tasks plugin's settings, the space's list. */
export type TaskStatusEntry = { mark: string; kind: TaskKind; name: string; source: 'built_in' | 'plugin' | 'own' }
export type TaskStatuses = {
  built_in: TaskStatusEntry[]
  /** Null when the space has no settings of the Tasks plugin. */
  plugin: TaskStatusEntry[] | null
  plugin_unreadable: boolean
  own: TaskStatusEntry[]
  /** All of them together, as the space reads its tasks. */
  statuses: TaskStatusEntry[]
}

export const everydayApi = {
  tasks: (query: TaskQuery) => api<TaskList>('/api/tasks', { query }),
  toggle: (task: Pick<TaskItem, 'path' | 'line' | 'raw'> & { file_hash?: string }, done: boolean, today: string) =>
    api<Toggled>('/api/tasks/toggle', {
      method: 'POST',
      body: { path: task.path, line: task.line, raw: task.raw, done, today, hash: task.file_hash },
    }),
  calendar: (month: string, today: string, space?: string) =>
    api<{ month: string; days: Record<string, CalendarDay> }>('/api/calendar', { query: { month, today, space } }),
  /** The daily note of a date in a space: opened, or made from the space's template. */
  daily: (space: string, date: string) =>
    api<{ path: string; created: boolean; template_missing?: boolean }>('/api/daily', { method: 'POST', body: { space, date, now: readerNow() } }),
  templates: (space: string) => api<Template[]>('/api/templates', { query: { space } }),
  preview: (path: string, title: string) => api<{ content: string }>('/api/templates/preview', { query: { path, title, now: readerNow() } }),
  options: (space: string) => api<SpaceOptions>(`/api/spaces/${encodeURIComponent(space)}/options`),
  dailyGuess: (space: string) => api<DailyGuess | null>(`/api/spaces/${encodeURIComponent(space)}/daily-guess`),
  setOptions: (space: string, options: Partial<SpaceOptions>) =>
    api<SpaceOptions>(`/api/spaces/${encodeURIComponent(space)}/options`, { method: 'PUT', body: options }),
  taskStatuses: (space: string) => api<TaskStatuses>(`/api/spaces/${encodeURIComponent(space)}/task-statuses`),
  setTaskStatuses: (space: string, own: Pick<TaskStatusEntry, 'mark' | 'kind' | 'name'>[]) =>
    api<TaskStatuses>(`/api/spaces/${encodeURIComponent(space)}/task-statuses`, { method: 'PUT', body: { own } }),
}

// --- Open to the outside (M7): MCP keys, drafts an AI proposed ----------------------------------------------------

export type McpLevel = 'read' | 'draft' | 'write'
/** `spaces`: the names of the spaces the key may see; null: every space the account may read. */
export type McpRight = 'allow' | 'ask' | 'deny'
export type McpGroup = 'read' | 'draft' | 'change' | 'risky'
export type McpKey = {
  id: number
  name: string
  level: McpLevel
  prefix: string
  created_at: string
  last_used_at: string | null
  spaces: string[] | null
  /** Rights per tool where the key differs from its group's default (block Y). */
  rights: Record<string, McpRight>
  /** `key` made here, `oauth` a connector that signed in. */
  kind: 'key' | 'oauth'
}
export type McpTool = { name: string; group: McpGroup; level: McpLevel; description: string }
export type McpTools = { tools: McpTool[]; defaults: Record<McpGroup, McpRight>; blocked: string[] }
export type McpRequest = {
  id: number
  key_name: string
  tool: string
  group: McpGroup
  description: string
  arguments: Record<string, unknown>
  status: 'waiting' | 'done' | 'failed' | 'declined' | 'expired'
  result: unknown
  created_at: string
  expires_at: string
  decided_at: string | null
}
export type ConsentInfo = { client_name: string; redirect_host: string; max_level: McpLevel; spaces: { id: number; name: string }[] }
export type DraftInfo = { id: number; path: string; title: string; new: boolean; key_name: string; reason: string; created_at: string }
export type DraftFull = DraftInfo & { content: string; current: string | null; changed: boolean }

export const mcpApi = {
  keys: () => api<{ allowed: boolean; max_level: McpLevel; keys: McpKey[] }>('/api/mcp/keys'),
  make: (name: string, level: McpLevel, spaces: number[] | null = null) =>
    api<{ key: McpKey; token: string }>('/api/mcp/keys', { method: 'POST', body: { name, level, spaces } }),
  revoke: (id: number) => api<void>(`/api/mcp/keys/${id}`, { method: 'DELETE' }),
  tools: () => api<McpTools>('/api/mcp/tools'),
  setRights: (id: number, rights: Record<string, McpRight>) => api<McpKey>(`/api/mcp/keys/${id}/rights`, { method: 'PUT', body: { rights } }),
  setBlocked: (tools: string[]) => api<McpTools>('/api/mcp/blocked', { method: 'PUT', body: { tools } }),
  requests: () => api<McpRequest[]>('/api/mcp/requests'),
  approve: (id: number, always: boolean) => api<McpRequest>(`/api/mcp/requests/${id}/approve`, { method: 'POST', body: { always } }),
  decline: (id: number) => api<McpRequest>(`/api/mcp/requests/${id}/decline`, { method: 'POST' }),
}

// --- API tokens for programs (n8n, nexdeck) ------------------------------------------------------------------------

export type ApiLevel = 'read' | 'write'
export type ApiToken = {
  id: number
  name: string
  level: ApiLevel
  prefix: string
  created_at: string
  last_used_at: string | null
  /** null: never runs out. */
  expires_at: string | null
  /** The operator blocked it for good. */
  blocked: boolean
  /** The spaces it may see, of those the account may read now; null: all of them. */
  spaces: string[] | null
}
/** Every token, for the operator: who it belongs to, never the token itself. */
export type AnyApiToken = Omit<ApiToken, 'spaces'> & { account: string; spaces: number | null }

export const apiTokensApi = {
  list: () => api<{ allowed: boolean; tokens: ApiToken[] }>('/api/api-tokens'),
  make: (name: string, level: ApiLevel, spaces: number[] | null, days: number | null) =>
    api<{ token: ApiToken; secret: string }>('/api/api-tokens', { method: 'POST', body: { name, level, spaces, days } }),
  remove: (id: number) => api<void>(`/api/api-tokens/${id}`, { method: 'DELETE' }),
  every: () => api<AnyApiToken[]>('/api/admin/api-tokens'),
  block: (id: number) => api<AnyApiToken>(`/api/admin/api-tokens/${id}/block`, { method: 'POST' }),
}

export type NotifyChoices = {
  email: boolean
  mention: boolean
  invite: boolean
  approval: boolean
  tasks: boolean
  tasks_time: string
  operator: boolean
  tokens: boolean
  /** The mail "X shared Y with you" (1.20.0, module teilen): on from the start, apart from `email`. */
  share_mail: boolean
}
export type NotifyView = {
  choices: NotifyChoices
  webhook: { set: boolean; host: string }
  email: { possible: boolean; server: boolean; address: string }
  operator: boolean
}

/** The own notifications (block Z2). */
export const notifyApi = {
  get: () => api<NotifyView>('/api/me/notify'),
  save: (change: { choices?: Partial<NotifyChoices>; webhook?: string }) => api<NotifyView>('/api/me/notify', { method: 'PUT', body: change }),
  test: () => api<Record<string, string>>('/api/me/notify/test', { method: 'POST' }),
}

/** A connector signing in for MCP (OAuth, block Y): what it asks for, and the answer. */
export const oauthApi = {
  info: (query: Record<string, string>) => api<ConsentInfo>('/api/oauth/authorize', { query }),
  answer: (body: Record<string, unknown>) => api<{ redirect: string }>('/api/oauth/authorize', { method: 'POST', body }),
}

export const draftsApi = {
  list: (path?: string) => api<DraftInfo[]>('/api/drafts', { query: { path } }),
  one: (id: number) => api<DraftFull>(`/api/drafts/${id}`),
  accept: (id: number) => api<{ path: string; conflict: string | null }>(`/api/drafts/${id}/accept`, { method: 'POST' }),
  discard: (id: number) => api<void>(`/api/drafts/${id}`, { method: 'DELETE' }),
}
