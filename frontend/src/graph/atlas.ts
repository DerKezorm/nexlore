/**
 * The atlas of one space (01.12.2026): the map as nexlore-ios draws it since its iPad round, worked out by the same
 * rules (`nexlore-ios/app/NexLore/Views/AreaMap.swift` and `Atlas.swift`; the rules in words in `ATLAS.md` beside
 * this file, checked on both sides against `atlas.fixture.json`).
 *
 * One space fills the view, always fitted. Its top groups (folders, or tags, or topics) are islands in their colour,
 * with their symbol and name on a pill, the groups within them lands, the notes dots sized by their links, all packed
 * as circles in circles (`pack`, as d3's `packSiblings`). Seen from afar the links between the islands are bands, as
 * thick as there are links, with their number; close up every link is a thin curve. Names only where they fit and
 * whole, none over another: the islands first, then the lands, then the notes with the most links.
 *
 * Nothing here draws or touches the page: `AtlasView` asks `plan` what to draw and draws it.
 */

// --- What the server sends (`/api/graph/atlas`) -----------------------------------------------------------------------

/** `[id, path, title, neighbours, group]`; the group (a key of `groups`) only for tags and topics. */
export type AtlasNote = [number, string, string, number, string?]
/** `[key, parent key or null, kind, name, palette slot or -1]`. */
export type AtlasGroup = [string, string | null, string, string, number]
export type AtlasCloud = 'folders' | 'tags' | 'topics'
export type AtlasData = {
  space: string
  cloud: AtlasCloud
  status: 'ready' | 'building'
  notes: AtlasNote[]
  links: [number, number][]
  elsewhere: [string, number][]
  groups: AtlasGroup[]
  manage?: boolean
  built?: string | null
}

/** A note of this name right at the top of a space is its inbox: a list, not a thought, so it stays off the map. */
export function isInbox(path: string, title: string): boolean {
  return (title === 'Eingang' || title === 'Inbox') && path.split('/').length === 2
}

// --- The tree -----------------------------------------------------------------------------------------------------------

export type Kind = 'space' | 'folder' | 'note'
export type Item = {
  key: string
  kind: Kind
  /** The group's own kind for tags and topics (`tag`, `untagged`, `topic`, …); `folder` for folders. */
  group: string
  name: string
  /** A space's or folder's vault path, a note's path, a group's key. */
  path: string
  parent: number | null
  children: number[]
  /** Notes in it, its groups' too; 1 for a note. */
  count: number
  note: number | null
  degree: number
  color: string
  icon: string | null
}

/** How groups look: the space's colour and symbol, a folder's (by hand, else worked out), a tag's or topic's slot. */
export type Style = {
  space: (name: string) => { color: string; icon: string | null }
  folder: (path: string) => { color: string; icon: string | null }
  slot: (slot: number) => string
  grey: string
  /** What a group of a tag or topic is called (`#herbs`, „Ohne Tag“). */
  label: (kind: string, name: string) => string
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
export const byName = (a: string, b: string) => collator.compare(a, b)

export class AreaTree {
  items: Item[] = []
  roots: number[] = []
  byKey = new Map<string, number>()
  byNote = new Map<number, number>()
  edges: [number, number][] = []

  constructor(data: Pick<AtlasData, 'notes' | 'links' | 'groups' | 'cloud'>, style: Style) {
    const groups = new Map(data.groups.map((group) => [group[0], group]))
    const used: string[] = []
    for (const [id, path, title, degree, groupKey] of data.notes) {
      if (isInbox(path, title)) continue
      const parts = path.split('/')
      if (parts.length < 2) continue
      if (!this.byKey.has('s:' + parts[0])) used.push(parts[0])
      let parent = this.group('space', 'space', parts[0], parts[0], null, style)
      if (data.cloud === 'folders') {
        for (let depth = 1; depth < parts.length - 1; depth++) {
          parent = this.group('folder', 'folder', parts[depth], parts.slice(0, depth + 1).join('/'), parent, style)
        }
      } else if (groupKey && groups.has(groupKey)) {
        // The group's chain from the top: each one under its parent.
        const chain: AtlasGroup[] = []
        for (let at: AtlasGroup | undefined = groups.get(groupKey); at && chain.length < 20; at = at[1] ? groups.get(at[1]) : undefined) chain.unshift(at)
        for (const [key, , kind, name, slot] of chain) {
          parent = this.group('folder', kind, style.label(kind, name), key, parent, style, slot)
        }
      }
      const index = this.items.length
      const above = this.items[parent]
      // A note in its folder's colour, grey when it lies loose in the space (the web's `folderColor`).
      this.items.push({
        key: 'n:' + id, kind: 'note', group: 'note', name: title, path, parent, children: [], count: 1, note: id, degree,
        color: above.kind === 'folder' ? above.color : style.grey, icon: null,
      })
      above.children.push(index)
      this.byKey.set('n:' + id, index)
      this.byNote.set(id, index)
      for (let up: number | null = parent; up !== null; up = this.items[up].parent) this.items[up].count += 1
    }
    this.roots = used.sort(byName).map((name) => this.byKey.get('s:' + name)!)
    // Groups before notes, each by name.
    for (const item of this.items) {
      if (item.kind === 'note') continue
      item.children.sort((a, b) => {
        const x = this.items[a]
        const y = this.items[b]
        if ((x.kind === 'note') !== (y.kind === 'note')) return x.kind === 'note' ? 1 : -1
        return byName(x.name, y.name)
      })
    }
    const seen = new Set<string>()
    for (const [a, b] of data.links) {
      const x = this.byNote.get(a)
      const y = this.byNote.get(b)
      if (x === undefined || y === undefined || x === y) continue
      const key = x < y ? `${x}-${y}` : `${y}-${x}`
      if (seen.has(key)) continue
      seen.add(key)
      this.edges.push([x, y])
    }
  }

  private group(kind: Kind, group: string, name: string, path: string, parent: number | null, style: Style, slot?: number): number {
    const key = (kind === 'space' ? 's:' : 'f:') + path
    const known = this.byKey.get(key)
    if (known !== undefined) return known
    let look: { color: string; icon: string | null }
    if (kind === 'space') look = style.space(path)
    else if (slot === undefined) look = style.folder(path)
    else {
      // A tag or topic: its slot, or the colour of the group it lies in (the server gives the top one's slot to all).
      look = { color: slot < 0 ? style.grey : style.slot(slot), icon: group === 'tag' || group === 'untagged' ? 'tag' : group === 'recent' ? 'clock' : 'sparkle' }
    }
    const index = this.items.length
    this.items.push({ key, kind, group, name, path, parent, children: [], count: 0, note: null, degree: 0, color: look.color, icon: look.icon })
    this.byKey.set(key, index)
    if (parent !== null) this.items[parent].children.push(index)
    return index
  }

  ancestors(i: number): number[] {
    const out: number[] = []
    for (let up = this.items[i].parent; up !== null; up = this.items[up].parent) out.push(up)
    return out
  }
}

// --- Circles packed in circles ----------------------------------------------------------------------------------------

export type Circle = { x: number; y: number; r: number }

export const noteRadius = (degree: number) => 4 + Math.min(4, Math.sqrt(degree) * 1.2)
export const bubbleRadius = (count: number) => 16 + 4.5 * Math.sqrt(count)
export const RING_PADDING = 10

/** Where everything of the tree lies, every group open: worked out once per tree, so nothing drifts while one looks. */
export class AreaLayout {
  circles = new Map<number, Circle>()
  /** Groups first (the outer before the inner), then the notes. */
  visible: number[] = []

  constructor(tree: AreaTree) {
    const offsets = new Map<number, [number, number]>()
    const radius = new Map<number, number>()
    const measure = (i: number): number => {
      const item = tree.items[i]
      let r: number
      if (item.kind === 'note') r = noteRadius(item.degree)
      else if (!item.children.length) r = bubbleRadius(item.count)
      else {
        const kids = item.children.map((c) => ({ x: 0, y: 0, r: measure(c) + (tree.items[c].kind === 'note' ? 3 : 6) }))
        const enclosing = packSiblings(kids)
        item.children.forEach((c, k) => offsets.set(c, [kids[k].x, kids[k].y]))
        r = enclosing + RING_PADDING
      }
      radius.set(i, r)
      return r
    }
    const tops = tree.roots.map((root) => ({ x: 0, y: 0, r: measure(root) + 18 }))
    packSiblings(tops)
    const place = (i: number, x: number, y: number) => {
      this.circles.set(i, { x, y, r: radius.get(i) ?? 10 })
      for (const c of tree.items[i].children) {
        const [ox, oy] = offsets.get(c) ?? [0, 0]
        place(c, x + ox, y + oy)
      }
    }
    tree.roots.forEach((root, k) => place(root, tops[k].x, tops[k].y))
    const depth = new Map<number, number>()
    for (const i of this.circles.keys()) depth.set(i, tree.ancestors(i).length)
    const open = (i: number) => tree.items[i].kind !== 'note' && tree.items[i].children.length > 0
    this.visible = [...this.circles.keys()].sort((a, b) => {
      const ra = open(a)
      const rb = open(b)
      if (ra !== rb) return ra ? -1 : 1
      if (ra) return depth.get(a)! - depth.get(b)!
      return a - b
    })
  }
}

/** Places the circles side by side around the origin, as d3's `packSiblings` (front chain, Wang et al.); returns the
 * radius of the circle around them all, which then lies around the origin. */
export function packSiblings(c: Circle[]): number {
  const n = c.length
  if (!n) return 0
  c[0].x = 0
  c[0].y = 0
  if (n === 1) return c[0].r
  c[0].x = -c[1].r
  c[1].x = c[0].r
  c[1].y = 0
  if (n === 2) {
    const mid = (c[0].x - c[0].r + c[1].x + c[1].r) / 2
    c[0].x -= mid
    c[1].x -= mid
    return c[0].r + c[1].r
  }
  placeBeside(c[1], c[0], c[2])
  const next = new Array<number>(n).fill(-1)
  const prev = new Array<number>(n).fill(-1)
  let a = 0
  let b = 1
  next[0] = 1
  prev[1] = 0
  next[1] = 2
  prev[2] = 1
  next[2] = 0
  prev[0] = 2
  let i = 3
  pack: while (i < n) {
    placeBeside(c[a], c[b], c[i])
    let j = next[b]
    let k = prev[a]
    let sj = c[b].r
    let sk = c[a].r
    do {
      if (sj <= sk) {
        if (intersects(c[j], c[i])) {
          b = j
          next[a] = b
          prev[b] = a
          continue pack
        }
        sj += c[j].r
        j = next[j]
      } else {
        if (intersects(c[k], c[i])) {
          a = k
          next[a] = b
          prev[b] = a
          continue pack
        }
        sk += c[k].r
        k = prev[k]
      }
    } while (j !== next[k])
    prev[i] = a
    next[i] = b
    next[a] = i
    prev[b] = i
    b = i
    let best = score(c, a, next[a])
    for (let cur = next[b]; cur !== b; cur = next[cur]) {
      const s = score(c, cur, next[cur])
      if (s < best) {
        a = cur
        best = s
      }
    }
    b = next[a]
    i += 1
  }
  const chain: Circle[] = [c[b]]
  for (let cur = next[b]; cur !== b; cur = next[cur]) chain.push(c[cur])
  const around = enclose(chain)
  for (const circle of c) {
    circle.x -= around.x
    circle.y -= around.y
  }
  return around.r
}

function placeBeside(b: Circle, a: Circle, c: Circle) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const d2 = dx * dx + dy * dy
  if (d2 > 0) {
    const a2 = (a.r + c.r) ** 2
    const b2 = (b.r + c.r) ** 2
    if (a2 > b2) {
      const x = (d2 + b2 - a2) / (2 * d2)
      const y = Math.sqrt(Math.max(0, b2 / d2 - x * x))
      c.x = b.x - x * dx - y * dy
      c.y = b.y - x * dy + y * dx
    } else {
      const x = (d2 + a2 - b2) / (2 * d2)
      const y = Math.sqrt(Math.max(0, a2 / d2 - x * x))
      c.x = a.x + x * dx - y * dy
      c.y = a.y + x * dy + y * dx
    }
  } else {
    c.x = a.x + c.r
    c.y = a.y
  }
}

function intersects(a: Circle, b: Circle): boolean {
  const dr = a.r + b.r - 1e-6
  const dx = b.x - a.x
  const dy = b.y - a.y
  return dr > 0 && dr * dr > dx * dx + dy * dy
}

function score(c: Circle[], i: number, j: number): number {
  const a = c[i]
  const b = c[j]
  const ab = a.r + b.r
  const dx = (a.x * b.r + b.x * a.r) / ab
  const dy = (a.y * b.r + b.y * a.r) / ab
  return dx * dx + dy * dy
}

/** A circle around all of them, a little larger than the least one at most: the centre walks towards the circle
 * sticking out farthest, ever less far (Bădoiu and Clarkson), 80 steps. */
export function enclose(circles: Circle[]): Circle {
  if (!circles.length) return { x: 0, y: 0, r: 0 }
  let cx = circles[0].x
  let cy = circles[0].y
  const farthest = (): [Circle, number] => {
    let best = circles[0]
    let reach = -1
    for (const c of circles) {
      const d = Math.hypot(c.x - cx, c.y - cy) + c.r
      if (d > reach) {
        best = c
        reach = d
      }
    }
    return [best, reach]
  }
  for (let step = 1; step <= 80; step++) {
    const [f] = farthest()
    const d = Math.hypot(f.x - cx, f.y - cy)
    const tx = d > 0 ? f.x + ((f.x - cx) / d) * f.r : f.x + f.r
    const ty = d > 0 ? f.y + ((f.y - cy) / d) * f.r : f.y
    const k = 1 / (step + 1)
    cx += (tx - cx) * k
    cy += (ty - cy) * k
  }
  return { x: cx, y: cy, r: farthest()[1] }
}

// --- The chooser --------------------------------------------------------------------------------------------------------

/** The kept space if it still has notes, else the one with the most notes (by name on a tie), else the first. */
export function chooseSpace(kept: string, spaces: string[], counts: Record<string, number>): string | null {
  const withNotes = spaces.filter((space) => (counts[space] ?? 0) > 0)
  if (withNotes.includes(kept)) return kept
  let best: string | null = null
  for (const space of withNotes) {
    if (best === null || counts[space] > counts[best] || (counts[space] === counts[best] && space < best)) best = space
  }
  return best ?? spaces[0] ?? null
}

// --- The model: tree, layout, camera ------------------------------------------------------------------------------------

export type Point = { x: number; y: number }
export type Rect = { x: number; y: number; w: number; h: number }
export type Hit = { kind: 'note'; id: number } | { kind: 'group'; index: number }
export type Island = { index: number; path: string; name: string; count: number; color: string; icon: string | null }
type Flight = { from: [number, number, number]; to: [number, number, number]; start: number }

export const MAX_SCALE = 12
/** Below this many times the fitted scale the map shows the bands between the islands instead of every link. */
export const DETAIL = 1.9
export const FLIGHT_MS = 600

const intersect = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const within = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h
const inset = (r: Rect, d: number): Rect => ({ x: r.x + d, y: r.y + d, w: r.w - 2 * d, h: r.h - 2 * d })

export class Atlas {
  tree: AreaTree | null = null
  layout: AreaLayout | null = null
  space = ''
  /** For every note its island: the group right below the space, or the space for a loose note. */
  islandOf = new Map<number, number>()
  neighbours = new Map<number, number[]>()
  /** Links between two islands, the fewest first. */
  bands: { a: number; b: number; n: number }[] = []
  /** The notes with the most links (a soft glow). */
  hubs = new Set<number>()
  islands: Island[] = []
  elsewhere: { space: string; links: number }[] = []

  camX = 0
  camY = 0
  scale = 1
  size = { w: 0, h: 0 }
  topRoom = 70
  bottomRoom = 40
  leftRoom = 0
  fitScale = 1
  flight: Flight | null = null
  /** A note to fly to once its space is laid out. */
  pending: number | null = null
  needsFit = true
  /** Less motion: a flight lands at once. */
  instant = false

  build(data: AtlasData, style: Style) {
    const spaceChanged = data.space !== this.space
    this.space = data.space
    const tree = new AreaTree(data, style)
    this.tree = tree
    this.layout = new AreaLayout(tree)
    this.islandOf.clear()
    this.neighbours.clear()
    const root = tree.roots[0]
    tree.items.forEach((item, i) => {
      if (item.kind !== 'note') return
      const chain = [i, ...tree.ancestors(i)]
      this.islandOf.set(i, chain.length === 2 ? root : chain.length > 2 ? chain[chain.length - 2] : i)
    })
    const counted = new Map<string, number>()
    for (const [a, b] of tree.edges) {
      if (!this.neighbours.has(a)) this.neighbours.set(a, [])
      if (!this.neighbours.has(b)) this.neighbours.set(b, [])
      this.neighbours.get(a)!.push(b)
      this.neighbours.get(b)!.push(a)
      const x = this.islandOf.get(a)
      const y = this.islandOf.get(b)
      if (x === undefined || y === undefined || x === y || x === root || y === root) continue
      const key = `${Math.min(x, y)}:${Math.max(x, y)}`
      counted.set(key, (counted.get(key) ?? 0) + 1)
    }
    // The fewest first; a pair named by its islands' paths, the smaller first, and on a tie ordered by them (the same
    // on both sides, whatever order the notes came in).
    const path = (i: number) => tree.items[i].path
    this.bands = [...counted].map(([key, n]) => {
      const [x, y] = key.split(':').map(Number)
      return path(x) < path(y) ? { a: x, b: y, n } : { a: y, b: x, n }
    })
    this.bands.sort((p, q) => p.n - q.n || (path(p.a) < path(q.a) ? -1 : path(p.a) > path(q.a) ? 1 : path(p.b) < path(q.b) ? -1 : path(p.b) > path(q.b) ? 1 : 0))
    const degrees = tree.items.filter((item) => item.kind === 'note').map((item) => item.degree).sort((x, y) => y - x)
    const bar = Math.max(4, degrees.length ? degrees[Math.min(degrees.length - 1, Math.max(0, Math.floor(degrees.length / 20)))] : 4)
    this.hubs = new Set(tree.items.flatMap((item, i) => (item.kind === 'note' && item.degree >= bar ? [i] : [])))
    this.islands = (root === undefined ? [] : tree.items[root].children)
      .filter((i) => tree.items[i].kind === 'folder')
      .map((i) => ({ index: i, path: tree.items[i].path, name: tree.items[i].name, count: tree.items[i].count, color: tree.items[i].color, icon: tree.items[i].icon }))
      .sort((p, q) => q.count - p.count || (p.name < q.name ? -1 : p.name > q.name ? 1 : 0))
    this.elsewhere = data.elsewhere.map(([space, links]) => ({ space, links }))
    if (spaceChanged) this.needsFit = true
  }

  /** What lies in the space: its islands and loose notes. */
  get bounds(): Rect | null {
    const tree = this.tree
    const root = tree?.roots[0]
    if (!tree || root === undefined || !this.layout) return null
    let x0 = Infinity
    let y0 = Infinity
    let x1 = -Infinity
    let y1 = -Infinity
    for (const i of tree.items[root].children) {
      const c = this.layout.circles.get(i)
      if (!c) continue
      x0 = Math.min(x0, c.x - c.r)
      y0 = Math.min(y0, c.y - c.r)
      x1 = Math.max(x1, c.x + c.r)
      y1 = Math.max(y1, c.y + c.r)
    }
    return x0 === Infinity ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
  }

  /** The room the space is fitted into: below the head, above the bottom, beside the legend. */
  get usable(): Rect {
    return { x: 16 + this.leftRoom, y: this.topRoom, w: Math.max(1, this.size.w - 32 - this.leftRoom), h: Math.max(1, this.size.h - this.topRoom - this.bottomRoom) }
  }

  target(box: Rect): [number, number, number] {
    const room = this.usable
    const s = Math.min(MAX_SCALE, Math.min(room.w / Math.max(box.w, 1), room.h / Math.max(box.h, 1)))
    const dx = (room.x + room.w / 2 - this.size.w / 2) / s
    const dy = (room.y + room.h / 2 - this.size.h / 2) / s
    return [box.x + box.w / 2 - dx, box.y + box.h / 2 - dy, s]
  }

  clampScale(s: number): number {
    return Math.min(Math.max(MAX_SCALE, this.fitScale * 30), Math.max(this.fitScale * 0.8, s))
  }

  /** The space never leaves the view: its middle stays within it. */
  keepInView() {
    const box = this.bounds
    if (!box) return
    const halfW = this.size.w / 2 / this.scale
    const halfH = this.size.h / 2 / this.scale
    this.camX = Math.min(Math.max(this.camX, box.x - halfW * 0.5), box.x + box.w + halfW * 0.5)
    this.camY = Math.min(Math.max(this.camY, box.y - halfH * 0.5), box.y + box.h + halfH * 0.5)
  }

  fit(animated: boolean, now = 0) {
    const box = this.bounds
    if (!box || this.size.w <= 0) return
    const [x, y, s] = this.target({ x: box.x - 6, y: box.y - 6, w: box.w + 12, h: box.h + 12 })
    this.fitScale = s
    if (animated) this.flight = { from: [this.camX, this.camY, this.scale], to: [x, y, s], start: now }
    else {
      this.camX = x
      this.camY = y
      this.scale = s
    }
  }

  flyToItem(i: number, now: number) {
    const c = this.layout?.circles.get(i)
    if (!c) return
    const [x, y, s] = this.target({ x: c.x - c.r - 8, y: c.y - c.r - 8, w: 2 * c.r + 16, h: 2 * c.r + 16 })
    this.flight = { from: [this.camX, this.camY, this.scale], to: [x, y, this.clampScale(s)], start: now }
  }

  flyToNote(id: number, now: number) {
    const i = this.tree?.byNote.get(id)
    const c = i === undefined ? undefined : this.layout?.circles.get(i)
    if (!c) return
    const s = this.clampScale(Math.max(this.scale, this.fitScale * 3.2))
    const room = this.usable
    const dx = (room.x + room.w / 2 - this.size.w / 2) / s
    const dy = (room.y + room.h / 2 - this.size.h / 2) / s
    this.flight = { from: [this.camX, this.camY, this.scale], to: [c.x - dx, c.y - dy, s], start: now }
  }

  zoomBy(factor: number, now: number) {
    this.flight = { from: [this.camX, this.camY, this.scale], to: [this.camX, this.camY, this.clampScale(this.scale * factor)], start: now }
  }

  /** Zoom about a point of the view (the wheel, two fingers). */
  zoomAt(p: Point, s: number) {
    const wx = (p.x - this.size.w / 2) / this.scale + this.camX
    const wy = (p.y - this.size.h / 2) / this.scale + this.camY
    this.scale = this.clampScale(s)
    this.camX = wx - (p.x - this.size.w / 2) / this.scale
    this.camY = wy - (p.y - this.size.h / 2) / this.scale
    this.flight = null
    this.keepInView()
  }

  /** One frame: fitted after a new space or size, a pending note flown to, the flight moved on. True while flying. */
  frame(now: number, size: { w: number; h: number }): boolean {
    const resized = size.w !== this.size.w || size.h !== this.size.h
    this.size = size
    if (!this.layout) return false
    if ((this.needsFit || resized) && size.w > 0) {
      this.needsFit = false
      this.fit(false)
    }
    if (this.pending !== null && this.tree?.byNote.has(this.pending)) {
      this.flyToNote(this.pending, now)
      this.pending = null
    }
    const f = this.flight
    if (!f) return false
    const t = this.instant ? 1 : Math.min(1, Math.max(0, (now - f.start) / FLIGHT_MS))
    const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2
    this.camX = f.from[0] + (f.to[0] - f.from[0]) * e
    this.camY = f.from[1] + (f.to[1] - f.from[1]) * e
    this.scale = f.from[2] + (f.to[2] - f.from[2]) * e
    if (t >= 1) this.flight = null
    return true
  }

  screen(x: number, y: number): Point {
    return { x: (x - this.camX) * this.scale + this.size.w / 2, y: (y - this.camY) * this.scale + this.size.h / 2 }
  }

  /** How close one looks: 1 is the whole space. */
  get closeness(): number {
    return this.scale / Math.max(this.fitScale, 0.0001)
  }

  /** A dot grows with the zoom only so far. */
  dotRadius(c: Circle): number {
    return Math.min(Math.max(c.r * this.scale, 1.6), Math.max(c.r * 1.6, 9))
  }

  /** What lies under a point of the view: a name first (what one reads is what one clicks), then the nearest dot,
   * then the innermost island that is still small on screen. */
  hit(p: Point, named: Mark[]): Hit | null {
    const tree = this.tree
    const layout = this.layout
    if (!tree || !layout) return null
    for (let k = named.length - 1; k >= 0; k--) {
      const r = named[k].rect
      const hit = named[k].hit
      if (!hit) continue
      if (p.x >= r.x - 6 && p.x <= r.x + r.w + 6 && p.y >= r.y - 6 && p.y <= r.y + r.h + 6) return hit
    }
    let best: [number, number] | null = null
    for (const i of layout.visible) {
      if (tree.items[i].kind !== 'note') continue
      const c = layout.circles.get(i)!
      const s = this.screen(c.x, c.y)
      const r = this.dotRadius(c)
      const d = Math.hypot(s.x - p.x, s.y - p.y)
      if (d <= Math.max(r + 6, 16) && d - r < (best?.[1] ?? Infinity)) best = [i, d - r]
    }
    if (best) return { kind: 'note', id: tree.items[best[0]].note! }
    let inside: number | null = null
    for (const i of layout.visible) {
      if (tree.items[i].kind !== 'folder') continue
      const c = layout.circles.get(i)!
      const s = this.screen(c.x, c.y)
      if (Math.hypot(s.x - p.x, s.y - p.y) <= c.r * this.scale && c.r * this.scale < Math.min(this.size.w, this.size.h) * 0.3) {
        if (inside === null || tree.ancestors(i).includes(inside)) inside = i
      }
    }
    return inside === null ? null : { kind: 'group', index: inside }
  }

  /** What to draw in this frame, with the notes of `focus` lit (chosen, or under the pointer). */
  plan(focus: number | null, measure: Measure): Plan {
    const tree = this.tree
    const layout = this.layout
    const out: Plan = { close: false, bands: [], groups: [], curves: [], dots: [], marks: [] }
    if (!tree || !layout) return out
    const view: Rect = { x: 0, y: 0, w: this.size.w, h: this.size.h }
    const focusItem = focus === null ? undefined : tree.byNote.get(focus)
    const near = new Set(focusItem === undefined ? [] : [focusItem, ...(this.neighbours.get(focusItem) ?? [])])
    const root = tree.roots[0]
    const notesShown = layout.visible.filter((i) => tree.items[i].kind === 'note').length
    const close = this.closeness >= DETAIL || focusItem !== undefined || notesShown <= 120
    out.close = close
    const bandMarks: { at: Point; n: number }[] = []
    if (!close) {
      for (const band of this.bands.slice(-16)) {
        const ca = layout.circles.get(band.a)
        const cb = layout.circles.get(band.b)
        if (!ca || !cb) continue
        const pa = this.screen(ca.x, ca.y)
        const pb = this.screen(cb.x, cb.y)
        const d = Math.hypot(pb.x - pa.x, pb.y - pa.y)
        const ra = ca.r * this.scale
        const rb = cb.r * this.scale
        if (d <= 1) continue
        const ux = (pb.x - pa.x) / d
        const uy = (pb.y - pa.y) / d
        const from = { x: pa.x + ux * ra * 0.6, y: pa.y + uy * ra * 0.6 }
        const to = { x: pb.x - ux * rb * 0.6, y: pb.y - uy * rb * 0.6 }
        out.bands.push({ from, to, control: control(from, to, 0.16), width: Math.min(14, 1.5 + 1.4 * Math.sqrt(band.n)), a: tree.items[band.a].color, b: tree.items[band.b].color })
        if (band.n >= 2 && d > ra + rb) bandMarks.push({ at: middle(from, to, 0.16), n: band.n })
      }
    }
    const groups = layout.visible.filter((i) => tree.items[i].kind === 'folder')
    for (const i of groups) {
      const c = layout.circles.get(i)!
      const s = this.screen(c.x, c.y)
      const r = c.r * this.scale
      if (!intersect({ x: s.x - r, y: s.y - r, w: 2 * r, h: 2 * r }, inset(view, -20))) continue
      out.groups.push({ index: i, x: s.x, y: s.y, r, top: tree.items[i].parent === root, color: tree.items[i].color, dim: focusItem !== undefined })
    }
    if (close) {
      const wide = inset(view, -40)
      for (const [a, b] of tree.edges) {
        const ca = layout.circles.get(a)!
        const cb = layout.circles.get(b)!
        const pa = this.screen(ca.x, ca.y)
        const pb = this.screen(cb.x, cb.y)
        if (!intersect({ x: Math.min(pa.x, pb.x), y: Math.min(pa.y, pb.y), w: Math.abs(pa.x - pb.x) + 1, h: Math.abs(pa.y - pb.y) + 1 }, wide)) continue
        const lit = focusItem !== undefined && (a === focusItem || b === focusItem)
        const alpha = lit ? 0.9 : focusItem === undefined ? (this.islandOf.get(a) === this.islandOf.get(b) ? 0.16 : 0.24) : 0.06
        out.curves.push({ from: pa, to: pb, control: control(pa, pb, 0.12), lit, alpha })
      }
    }
    const dotView = inset(view, -12)
    for (const i of layout.visible) {
      if (tree.items[i].kind !== 'note') continue
      const c = layout.circles.get(i)!
      const s = this.screen(c.x, c.y)
      if (s.x < dotView.x || s.y < dotView.y || s.x > dotView.x + dotView.w || s.y > dotView.y + dotView.h) continue
      const lit = focusItem === undefined || near.has(i)
      out.dots.push({ index: i, x: s.x, y: s.y, r: this.dotRadius(c), color: tree.items[i].color, lit, hub: this.hubs.has(i) && lit, focus: i === focusItem })
    }

    // Names where they fit, whole and none over another: the islands' pills first, then the lands, then the band
    // numbers, then the notes by their links.
    const taken: Rect[] = []
    const room = inset(view, 4)
    const free = (rect: Rect) => within(room, rect) && !taken.some((other) => intersect(other, rect))
    const pills = groups
      .map((i) => {
        const r = layout.circles.get(i)!.r * this.scale
        const top = tree.items[i].parent === root
        return { i, r, top, weight: (top ? 1e6 : 0) + r }
      })
      .filter((p) => p.top || p.r >= 46)
      .sort((p, q) => q.weight - p.weight)
    for (const { i, r, top } of pills) {
      const item = tree.items[i]
      const c = layout.circles.get(i)!
      const s = this.screen(c.x, c.y)
      const font = top ? 13 : 12
      const icon = font + 1
      const nameW = Math.min(220, measure(item.name, 'pill', font))
      const countW = measure(String(item.count), 'count', font - 2)
      // Two pixels more than measured: the page rounds its text up where the measure did not.
      const w = Math.min(260, 10 + icon + 6 + nameW + 6 + countW + 10 + 2)
      const h = PILL_LINE[font] + 10
      // On the island's rim at the top while it is large, in its middle while it is small.
      const y = r > 70 ? s.y - r + h / 2 + 6 : s.y
      const rect = { x: s.x - w / 2, y: y - h / 2, w, h }
      if (!free(rect)) continue
      taken.push(rect)
      out.marks.push({ kind: 'pill', rect, hit: { kind: 'group', index: i }, text: item.name, count: item.count, color: item.color, icon: item.icon, top, font, nameW })
    }
    for (const mark of [...bandMarks].reverse()) {
      const m = measure(String(mark.n), 'band', 11)
      const rect = { x: mark.at.x - m / 2 - 7, y: mark.at.y - 17 / 2, w: m + 14, h: 17 }
      if (!free(rect)) continue
      taken.push(rect)
      out.marks.push({ kind: 'band', rect, text: String(mark.n) })
    }
    const notes: [number, number][] = []
    for (const dot of out.dots) {
      const i = dot.index
      const wanted = i === focusItem ? 3e6 : near.has(i) && focusItem !== undefined ? 2e6 : 0
      if (wanted === 0 && dot.r < 3.2) continue
      notes.push([i, wanted + tree.items[i].degree * 10 + dot.r])
    }
    notes.sort((p, q) => q[1] - p[1])
    const byIndex = new Map(out.dots.map((dot) => [dot.index, dot]))
    let shown = 0
    for (const [i, weight] of notes) {
      if (weight < 1e6 && shown >= (close ? 90 : 24)) break
      const item = tree.items[i]
      const dot = byIndex.get(i)!
      const title = [...item.name].length > 34 ? [...item.name].slice(0, 32).join('') + '…' : item.name
      const lit = i === focusItem
      const m = measure(title, lit ? 'focus' : 'note', lit ? 13 : 11.5)
      const h = NOTE_LINE[lit ? 13 : 11.5] + 4
      // Right of the dot, else left of it, else below.
      const tries: Rect[] = [
        { x: dot.x + dot.r + 5, y: dot.y - h / 2, w: m + 10, h },
        { x: dot.x - dot.r - 5 - m - 10, y: dot.y - h / 2, w: m + 10, h },
        { x: dot.x - m / 2 - 5, y: dot.y + dot.r + 4, w: m + 10, h },
      ]
      // Only the chosen note's own name stands even where there is no room (the app forces its neighbours' too).
      const rect = tries.find(free) ?? (weight >= 3e6 ? tries[0] : undefined)
      if (!rect) continue
      taken.push(rect)
      shown += 1
      out.marks.push({ kind: 'note', rect, hit: { kind: 'note', id: item.note! }, text: title, full: item.name, lit, dim: focusItem !== undefined && !near.has(i) })
    }
    return out
  }
}

/** Line heights of the names, so the boxes measured here are the boxes the page shows. */
export const PILL_LINE: Record<number, number> = { 13: 16, 12: 15 }
export const NOTE_LINE: Record<number, number> = { 13: 16, 11.5: 14 }

/** The width of a text in the font of its kind of name. */
export type Measure = (text: string, kind: 'pill' | 'count' | 'band' | 'note' | 'focus', size: number) => number

export type Mark =
  | { kind: 'pill'; rect: Rect; hit: Hit; text: string; count: number; color: string; icon: string | null; top: boolean; font: number; nameW: number }
  | { kind: 'band'; rect: Rect; text: string; hit?: undefined }
  | { kind: 'note'; rect: Rect; hit: Hit; text: string; full: string; lit: boolean; dim: boolean }

export type Plan = {
  close: boolean
  bands: { from: Point; to: Point; control: Point; width: number; a: string; b: string }[]
  groups: { index: number; x: number; y: number; r: number; top: boolean; color: string; dim: boolean }[]
  curves: { from: Point; to: Point; control: Point; lit: boolean; alpha: number }[]
  dots: { index: number; x: number; y: number; r: number; color: string; lit: boolean; hub: boolean; focus: boolean }[]
  marks: Mark[]
}

export function control(a: Point, b: Point, bend: number): Point {
  const mx = (a.x + b.x) / 2
  const my = (a.y + b.y) / 2
  return { x: mx - (b.y - a.y) * bend, y: my + (b.x - a.x) * bend }
}

export function middle(a: Point, b: Point, bend: number): Point {
  const c = control(a, b, bend)
  return { x: 0.25 * a.x + 0.5 * c.x + 0.25 * b.x, y: 0.25 * a.y + 0.5 * c.y + 0.25 * b.y }
}
