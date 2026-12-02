/** Which bubble names win where they would overlap. */
import { SYMBOLS } from '../lib/symbols'
import { symbolPaths, toPath } from '../lib/symbolPaths'
import { closedLabelPriority, drawLabels } from './labels'

describe('names of closed bubbles', () => {
  it('put bigger bubbles first', () => {
    expect(closedLabelPriority(400, 0)).toBeGreaterThan(closedLabelPriority(80, 0))
  })

  it('let a bubble that is opening give way to every closed bubble inside it', () => {
    // A space seen whole but starting to open: its fading name must not hide the names of its folders.
    expect(closedLabelPriority(2000, 0.3)).toBeLessThan(closedLabelPriority(20, 0))
    expect(closedLabelPriority(2000, 0.01)).toBeGreaterThan(closedLabelPriority(20, 0))
  })
})

describe('a symbol chosen by hand', () => {
  /** A canvas that only notes what is drawn, and in which colour. */
  function recorder() {
    const shapes: { how: 'stroke' | 'fill'; colour: string; d: string }[] = []
    const ctx = {
      font: '', textAlign: '', textBaseline: '', globalAlpha: 1, lineWidth: 1, lineCap: '', lineJoin: '',
      strokeStyle: '', fillStyle: '',
      measureText: (text: string) => ({ width: text.length * 6 }),
      save: () => undefined, restore: () => undefined, translate: () => undefined, scale: () => undefined,
      fillText: () => undefined, strokeText: () => undefined,
      stroke(shape: { d: string }) { shapes.push({ how: 'stroke', colour: ctx.strokeStyle, d: shape.d }) },
      fill(shape: { d: string }) { shapes.push({ how: 'fill', colour: ctx.fillStyle, d: shape.d }) },
    }
    return { ctx: ctx as unknown as CanvasRenderingContext2D, shapes }
  }

  beforeEach(() => {
    vi.stubGlobal('Path2D', class { constructor(public d: string) {} })
  })
  afterEach(() => vi.unstubAllGlobals())

  const label = (icon: string | null) => ({
    x: 200, y: 150, text: 'Homelab', size: 14, weight: 600, color: '#e5e7eb', alpha: 1, baseline: 'middle' as const,
    priority: 300, icon, iconColor: '#38bdf8',
  })

  it('is drawn above the name, in the colour of the folder: a symbol of the kit as lucide-react draws it', () => {
    const { ctx, shapes } = recorder()
    expect(drawLabels(ctx, [label('server')], '#000', 400, 300)).toBe(1)
    // lucide's server: two rounded rects and two lines, every element as a path.
    expect(shapes.map((shape) => shape.d)).toEqual(symbolPaths('server'))
    expect(shapes).toHaveLength(4)
    expect(shapes[0].d).toMatch(/^M4 2h16a2 2 0 0 1 2 2/)
    expect(new Set(shapes.map((shape) => shape.colour))).toEqual(new Set(['#38bdf8']))
  })

  it("draws nexlore's own marks where the name is none of the catalogue, and nothing for an unknown one", () => {
    const own = recorder()
    drawLabels(own.ctx, [label('template')], '#000', 400, 300)
    expect(own.shapes.map((shape) => shape.d)).toEqual((SYMBOLS.template as { d: string }[]).map((path) => path.d))
    const unknown = recorder()
    drawLabels(unknown.ctx, [label('no-such-symbol')], '#000', 400, 300)
    expect(unknown.shapes).toEqual([])
    expect(symbolPaths('no-such-symbol')).toBeUndefined()
    expect(symbolPaths('code-xml')?.length).toBe(3)
  })

  it('turns every element of lucide into a path', () => {
    expect(toPath('line', { x1: '1', y1: '2', x2: '3', y2: '4' })).toBe('M1 2L3 4')
    expect(toPath('polyline', { points: '1 2 3 4 5 6' })).toBe('M1 2L3 4L5 6')
    expect(toPath('polygon', { points: '1,2 3,4 5,6' })).toBe('M1 2L3 4L5 6Z')
    expect(toPath('rect', { x: '2', y: '3', width: '10', height: '6' })).toBe('M2 3h10v6h-10Z')
    expect(toPath('circle', { cx: '12', cy: '12', r: '10' })).toBe('M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0')
    // Rounded corners: four arcs, and the straight parts between them.
    const rounded = toPath('rect', { x: '2', y: '2', width: '20', height: '10', rx: '2' })
    expect(rounded.match(/a2 2 0 0 1/g)).toHaveLength(4)
    expect(rounded).toContain('h16')
    expect(() => toPath('text', {})).toThrow()
  })

  it('takes room of its own: a name just above it gives way', () => {
    const above = { ...label(null), y: 150 - 22, text: 'Other', priority: 100, iconColor: undefined }
    expect(drawLabels(recorder().ctx, [label(null), { ...above }], '#000', 400, 300)).toBe(2)
    expect(drawLabels(recorder().ctx, [label('server'), { ...above }], '#000', 400, 300)).toBe(1)
  })
})
