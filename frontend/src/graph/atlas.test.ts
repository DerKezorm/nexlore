/**
 * The atlas's rules: the same cases as nexlore-ios's `AtlasTests.swift`, and the shared numbers of `atlas.fixture.json`
 * (the app checks the same file, so both pack, colour and order alike).
 */
import fixture from './atlas.fixture.json'
import { AreaLayout, AreaTree, Atlas, chooseSpace, packSiblings, type AtlasData, type AtlasNote, type Measure, type Style } from './atlas'

const style: Style = {
  space: () => ({ color: '#fbbf24', icon: 'home' }),
  folder: (path) => (path.startsWith('Haus/Technik') ? { color: '#38bdf8', icon: path === 'Haus/Technik' ? 'l:wrench' : null } : { color: '#a3e635', icon: null }),
  slot: (slot) => `#slot${slot}`,
  grey: '#9a9aa8',
  label: (kind, name) => (kind === 'tag' ? '#' + name : kind === 'untagged' ? 'Ohne Tag' : name),
}

/** Every character as wide as a third of its size: enough to measure overlaps. */
const measure: Measure = (text, _kind, size) => Math.ceil(text.length * size * 0.55)

function paths(): string[] {
  const out: string[] = []
  for (let i = 0; i < 120; i++) out.push(`Haus/Technik/Teil ${i}.md`)
  for (let i = 0; i < 20; i++) out.push(`Haus/Technik/Server/Platte ${i}.md`)
  for (let i = 0; i < 40; i++) out.push(`Haus/Garten/Beet ${i}.md`)
  return [...out, 'Haus/Lose.md', 'Haus/Eingang.md']
}

function data(list: string[], links: [number, number][] = [], space = 'Haus'): AtlasData {
  const notes: AtlasNote[] = list.map((path, id) => [id, path, path.split('/').pop()!.replace(/\.md$/, ''), 1])
  return { space, cloud: 'folders', status: 'ready', notes, links, elsewhere: [['Privat', 2]], groups: [] }
}

function built(size = { w: 1200, h: 1000 }, links: [number, number][] = []): Atlas {
  const atlas = new Atlas()
  atlas.topRoom = 70
  atlas.bottomRoom = 150
  atlas.build(data(paths(), links), style)
  atlas.frame(0, size)
  return atlas
}

describe('the chooser', () => {
  const counts = { Haus: 181, Privat: 2, Leer: 0 }
  it('keeps the choice while the space has notes, else takes the largest', () => {
    expect(chooseSpace('Privat', ['Privat', 'Haus', 'Leer'], counts)).toBe('Privat')
    expect(chooseSpace('', ['Privat', 'Haus', 'Leer'], counts)).toBe('Haus')
    expect(chooseSpace('Weg', ['Privat', 'Haus', 'Leer'], counts)).toBe('Haus')
    expect(chooseSpace('Leer', ['Privat', 'Haus', 'Leer'], counts)).toBe('Haus')
    expect(chooseSpace('', ['B', 'A'], { A: 3, B: 3 })).toBe('A')
    expect(chooseSpace('', ['Leer'], {})).toBe('Leer')
  })
})

describe('the tree', () => {
  it('holds one space, its islands by size, the inbox left off, colours as the sidebar has them', () => {
    const atlas = built()
    const tree = atlas.tree!
    expect(tree.roots.map((i) => tree.items[i].name)).toEqual(['Haus'])
    expect(tree.items.filter((item) => item.kind === 'note')).toHaveLength(181)
    expect(atlas.islands.map((island) => [island.name, island.count])).toEqual([['Technik', 140], ['Garten', 40]])
    const technik = tree.byKey.get('f:Haus/Technik')!
    const server = tree.byKey.get('f:Haus/Technik/Server')!
    expect(tree.items[technik]).toMatchObject({ icon: 'l:wrench', color: '#38bdf8' })
    expect(tree.items[server]).toMatchObject({ icon: null, color: '#38bdf8' })
    expect(tree.items[tree.byNote.get(0)!].color).toBe('#38bdf8')
    expect(tree.items[tree.byNote.get(180)!].color).toBe('#9a9aa8')
    expect(atlas.elsewhere).toEqual([{ space: 'Privat', links: 2 }])
    // Groups before notes, by name with numbers counted.
    const kids = tree.items[technik].children.map((i) => tree.items[i].name)
    expect(kids.slice(0, 4)).toEqual(['Server', 'Teil 0', 'Teil 1', 'Teil 2'])
    expect(kids.indexOf('Teil 10')).toBeGreaterThan(kids.indexOf('Teil 9'))
  })

  it('takes tags and topics from the groups the server names', () => {
    const tagged: AtlasData = {
      space: 'G', cloud: 'tags', status: 'ready', elsewhere: [], links: [[1, 2], [2, 1]],
      notes: [[1, 'G/a.md', 'a', 1, 't:herbs/kitchen'], [2, 'G/b.md', 'b', 1, 'untagged'], [3, 'G/Inbox.md', 'Inbox', 0, 'untagged']],
      groups: [['t:herbs', null, 'tag', 'herbs', 4], ['t:herbs/kitchen', 't:herbs', 'tag', 'herbs/kitchen', 4], ['untagged', null, 'untagged', '', -1]],
    }
    const tree = new AreaTree(tagged, style)
    const kitchen = tree.byKey.get('f:t:herbs/kitchen')!
    expect(tree.items[kitchen]).toMatchObject({ name: '#herbs/kitchen', color: '#slot4', icon: 'tag' })
    expect(tree.items[tree.items[kitchen].parent!].name).toBe('#herbs')
    expect(tree.items[tree.byKey.get('f:untagged')!]).toMatchObject({ name: 'Ohne Tag', color: '#9a9aa8' })
    expect(tree.edges).toHaveLength(1)
    expect(tree.byNote.has(3)).toBe(false)
  })
})

describe('the camera', () => {
  it('fits the space below the head and above the bottom, and never lets it go', () => {
    for (const size of [{ w: 402, h: 874 }, { w: 1210, h: 1032 }, { w: 700, h: 1200 }]) {
      const atlas = built(size)
      const box = atlas.bounds!
      const a = atlas.screen(box.x, box.y)
      const b = atlas.screen(box.x + box.w, box.y + box.h)
      expect(a.x).toBeGreaterThanOrEqual(15)
      expect(b.x).toBeLessThanOrEqual(size.w - 15)
      expect(a.y).toBeGreaterThanOrEqual(69)
      expect(b.y).toBeLessThanOrEqual(size.h - 149)
      expect(Math.max((b.x - a.x) / (size.w - 32), (b.y - a.y) / (size.h - 220))).toBeGreaterThan(0.9)
      // In the middle of the room below the head and above the bottom.
      const room = atlas.usable
      expect(Math.abs((a.x + b.x) / 2 - (room.x + room.w / 2))).toBeLessThan(1)
      expect(Math.abs((a.y + b.y) / 2 - (room.y + room.h / 2))).toBeLessThan(1)
      atlas.camX += 100_000
      atlas.camY -= 100_000
      atlas.keepInView()
      const c = atlas.screen(box.x + box.w / 2, box.y + box.h / 2)
      expect(c.x).toBeGreaterThan(-size.w)
      expect(c.x).toBeLessThan(2 * size.w)
      expect(c.y).toBeGreaterThan(-size.h)
      expect(c.y).toBeLessThan(2 * size.h)
      expect(atlas.clampScale(0.0001)).toBeGreaterThanOrEqual(atlas.fitScale * 0.8 - 0.0001)
    }
  })

  it('flies to a note and lands there', () => {
    const atlas = built()
    atlas.flyToNote(7, 0)
    atlas.frame(10_000, atlas.size)
    const c = atlas.layout!.circles.get(atlas.tree!.byNote.get(7)!)!
    const at = atlas.screen(c.x, c.y)
    const room = atlas.usable
    expect(Math.abs(at.x - (room.x + room.w / 2))).toBeLessThan(0.5)
    expect(Math.abs(at.y - (room.y + room.h / 2))).toBeLessThan(0.5)
    expect(atlas.closeness).toBeGreaterThanOrEqual(3.19)
    expect(atlas.flight).toBeNull()
  })
})

describe('what a click hits', () => {
  it('a note on its dot, a small land beside its dots, nothing outside', () => {
    const atlas = built()
    const c = atlas.layout!.circles.get(atlas.tree!.byNote.get(180)!)!
    expect(atlas.hit(atlas.screen(c.x, c.y), [])).toEqual({ kind: 'note', id: 180 })
    const server = atlas.tree!.byKey.get('f:Haus/Technik/Server')!
    const s = atlas.layout!.circles.get(server)!
    expect(atlas.hit(atlas.screen(s.x + s.r * 0.97, s.y), [])).not.toBeNull()
    expect(atlas.hit({ x: 2, y: 2 }, [])).toBeNull()
  })

  it('a name before what lies under it', () => {
    const atlas = built()
    const plan = atlas.plan(null, measure)
    const pill = plan.marks.find((mark) => mark.kind === 'pill')!
    expect(atlas.hit({ x: pill.rect.x + 2, y: pill.rect.y + 2 }, plan.marks)).toEqual(pill.hit)
  })
})

describe('what is drawn', () => {
  const links: [number, number][] = []
  for (let i = 0; i < 30; i++) links.push([i, 140 + (i % 40)])
  links.push([0, 1], [2, 3])

  it('names whole in the view and never one over another, at every distance', () => {
    const atlas = built({ w: 1100, h: 800 }, links)
    for (const factor of [1, 1.5, 2.5, 6]) {
      atlas.scale = atlas.fitScale * factor
      for (const focus of [null, 0]) {
        const marks = atlas.plan(focus, measure).marks
        for (const [k, a] of marks.entries()) {
          expect(a.rect.x).toBeGreaterThanOrEqual(4)
          expect(a.rect.y).toBeGreaterThanOrEqual(4)
          expect(a.rect.x + a.rect.w).toBeLessThanOrEqual(1096)
          expect(a.rect.y + a.rect.h).toBeLessThanOrEqual(796)
          for (const b of marks.slice(k + 1)) {
            const apart = a.rect.x + a.rect.w <= b.rect.x || b.rect.x + b.rect.w <= a.rect.x || a.rect.y + a.rect.h <= b.rect.y || b.rect.y + b.rect.h <= a.rect.y
            expect(apart, `${a.kind} ${'text' in a ? a.text : ''} over ${'text' in b ? b.text : ''}`).toBe(true)
          }
        }
      }
    }
  })

  it('bands between the islands from afar, every link close up', () => {
    const atlas = built({ w: 1100, h: 800 }, links)
    const far = atlas.plan(null, measure)
    expect(far.close).toBe(false)
    expect(far.curves).toHaveLength(0)
    expect(far.bands).toHaveLength(1)
    expect(far.marks.filter((mark) => mark.kind === 'band').map((mark) => mark.text)).toEqual(['30'])
    atlas.scale = atlas.fitScale * 2
    const near = atlas.plan(null, measure)
    expect(near.close).toBe(true)
    expect(near.bands).toHaveLength(0)
    expect(near.curves.length).toBeGreaterThan(0)
    // A chosen note shows its links from afar too, lit, and the rest dimmed.
    atlas.scale = atlas.fitScale
    const chosen = atlas.plan(0, measure)
    expect(chosen.close).toBe(true)
    expect(chosen.curves.filter((curve) => curve.lit)).toHaveLength(2)
    expect(chosen.dots.filter((dot) => dot.lit).map((dot) => atlas.tree!.items[dot.index].note).sort((a, b) => a! - b!)).toEqual([0, 1, 140])
    expect(chosen.marks.some((mark) => mark.kind === 'note' && mark.lit)).toBe(true)
  })

  it('from afar the 16 most linked pairs of islands, numbered from two links on', () => {
    const list: string[] = []
    for (let f = 0; f < 20; f++) for (let n = 0; n < 8; n++) list.push(`S/F${String(f).padStart(2, '0')}/n${n}.md`)
    // F00 and F01 once, F01 and F02 twice, … : pair k with k+1 links.
    const pairs: [number, number][] = []
    for (let f = 0; f < 19; f++) for (let k = 0; k <= f; k++) pairs.push([f * 8 + (k % 8), (f + 1) * 8 + Math.floor(k / 8)])
    const atlas = new Atlas()
    atlas.build(data(list, pairs, 'S'), style)
    atlas.frame(0, { w: 1400, h: 1000 })
    const plan = atlas.plan(null, measure)
    expect(plan.close).toBe(false)
    expect(plan.bands).toHaveLength(16)
    // The thickest 16 of 19 pairs: 4 to 19 links.
    const widths = (ns: number[]) => ns.map((n) => Math.min(14, 1.5 + 1.4 * Math.sqrt(n)))
    expect(plan.bands.map((band) => band.width).sort((a, b) => a - b)).toEqual(widths(Array.from({ length: 16 }, (_, k) => k + 4)))
    const small = list.slice(0, 16)
    const two = new Atlas()
    two.build(data([...small, ...Array.from({ length: 130 }, (_, k) => `S/Z/x${k}.md`)], [[0, 8]], 'S'), style)
    two.frame(0, { w: 1400, h: 1000 })
    const single = two.plan(null, measure)
    expect(single.bands).toHaveLength(1)
    expect(single.marks.filter((mark) => mark.kind === 'band')).toHaveLength(0)
  })

  it('the most linked twentieth glows, at least four links', () => {
    const list = Array.from({ length: 40 }, (_, k) => `S/F/n${k}.md`)
    const atlas = new Atlas()
    atlas.build({ ...data(list, [], 'S'), notes: list.map((path, id) => [id, path, 'n' + id, 40 - id]) }, style)
    expect([...atlas.hubs].map((i) => atlas.tree!.items[i].note).sort((a, b) => a! - b!)).toEqual([0, 1, 2])
    const few = new Atlas()
    few.build({ ...data(list, [], 'S'), notes: list.map((path, id) => [id, path, 'n' + id, id % 4]) }, style)
    expect(few.hubs.size).toBe(0)
  })

  it('the islands first, the top one on its rim', () => {
    const atlas = built()
    const plan = atlas.plan(null, measure)
    const pills = plan.marks.filter((mark) => mark.kind === 'pill')
    expect(pills.slice(0, 2).map((mark) => mark.text).sort()).toEqual(['Garten', 'Technik'])
    expect(plan.marks.indexOf(pills[0])).toBe(0)
  })
})

describe('circles packed in circles', () => {
  it('neither overlap nor leave their circle, and lie close', () => {
    let seed = 7
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (const n of [1, 2, 3, 4, 7, 30, 250]) {
      const circles = Array.from({ length: n }, () => ({ x: 0, y: 0, r: 3 + random() * 37 }))
      const around = packSiblings(circles)
      for (const [i, a] of circles.entries()) {
        expect(Math.hypot(a.x, a.y) + a.r).toBeLessThanOrEqual(around + 0.01)
        for (const b of circles.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(a.r + b.r - 0.01)
      }
      const area = circles.reduce((sum, c) => sum + c.r * c.r, 0)
      expect(around * around).toBeLessThanOrEqual(area * (n < 3 ? 4.1 : 3.2))
    }
  })

  it('lays out 30,000 notes in time', () => {
    const list: string[] = []
    for (let i = 0; i < 30_000; i++) list.push(`S/F${i % 12}/G${i % 7}/n ${i}.md`)
    const links: [number, number][] = Array.from({ length: 60_000 }, (_, i) => [i % 30_000, (i * 7919) % 30_000])
    const started = performance.now()
    const atlas = new Atlas()
    atlas.build(data(list, links, 'S'), style)
    atlas.frame(0, { w: 1400, h: 900 })
    const builtIn = performance.now() - started
    const planned = performance.now()
    atlas.plan(null, measure)
    const plannedIn = performance.now() - planned
    expect(builtIn).toBeLessThan(4000)
    expect(plannedIn).toBeLessThan(400)
  })
})

describe('the numbers both sides share (atlas.fixture.json)', () => {
  it('pack', () => {
    for (const probe of fixture.pack) {
      const circles = probe.radii.map((r) => ({ x: 0, y: 0, r }))
      const around = packSiblings(circles)
      expect(around).toBeCloseTo(probe.around, 2)
      circles.forEach((c, k) => {
        expect(c.x).toBeCloseTo(probe.circles[k][0], 2)
        expect(c.y).toBeCloseTo(probe.circles[k][1], 2)
      })
    }
  })

  it('tree, layout, bands, hubs', () => {
    const atlas = new Atlas()
    atlas.build({ ...data(fixture.atlas.paths, fixture.atlas.links as [number, number][]), notes: fixture.atlas.paths.map((path, id) => [id, path, path.split('/').pop()!.replace(/\.md$/, ''), fixture.atlas.degrees[id]]) }, style)
    const tree = atlas.tree!
    expect(atlas.islands.map((island) => [island.name, island.count])).toEqual(fixture.atlas.islands)
    expect(atlas.bands.map((band) => [tree.items[band.a].path, tree.items[band.b].path, band.n])).toEqual(fixture.atlas.bands)
    expect([...atlas.hubs].map((i) => tree.items[i].path).sort()).toEqual(fixture.atlas.hubs)
    const layout = new AreaLayout(tree)
    for (const [key, x, y, r] of fixture.atlas.circles as [string, number, number, number][]) {
      const index = key.startsWith('p:') ? tree.items.findIndex((item) => item.kind === 'note' && item.path === key.slice(2)) : tree.byKey.get(key)!
      const c = layout.circles.get(index)!
      expect(c.x).toBeCloseTo(x, 2)
      expect(c.y).toBeCloseTo(y, 2)
      expect(c.r).toBeCloseTo(r, 2)
    }
  })
})
