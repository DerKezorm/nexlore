/**
 * Draws the atlas (`atlas.ts`): circles, bands, curves and dots on a 2D canvas, the names above it as real buttons
 * (they take no pointer, the canvas finds what lies under it, names first; but they take the keyboard and a screen
 * reader). Drag moves, the wheel or two fingers zoom about the pointer, a click on a note chooses it and a second one
 * opens it, a click on a small island flies there. The pointer over a note lights it and its neighbours.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'

import { LookIcon } from '../components/LookIcon'
import { ownMark } from '../lib/looks'
import { THEME_EVENT } from '../lib/theme'
import { Atlas, NOTE_LINE, PILL_LINE, type Hit, type Mark, type Measure, type Plan } from './atlas'

export type AtlasHandle = {
  fit: () => void
  zoomBy: (factor: number) => void
  flyToItem: (index: number) => void
  flyToNote: (id: number) => void
  /** Draw again: the model or the room changed. */
  wake: () => void
}

type Props = {
  atlas: Atlas
  /** Counts up whenever the atlas was built anew. */
  revision: number
  selected: number | null
  onSelect: (id: number | null) => void
  onOpen: (id: number) => void
  label: string
  notesLabel: (count: number) => string
  /** The soft glow of the most linked notes (Settings › Looks › „Glow on the map“). */
  glow: boolean
}

type Colours = { ground: string; card: string; ink: string; muted: string; line: string; accent: string }

const FONT = "'Inter Variable', 'Segoe UI', system-ui, -apple-system, sans-serif"
const FONTS: Record<Parameters<Measure>[1], string> = {
  pill: '600',
  count: '500',
  band: '600',
  note: '500',
  focus: '700',
}

/** Any CSS colour as rgba() with an alpha: the canvas writes it out in a form it reads back. */
const probe = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
const parsed = new Map<string, [number, number, number]>()
function rgba(color: string, alpha: number): string {
  let rgb = parsed.get(color)
  if (!rgb) {
    rgb = [128, 128, 128]
    if (probe) {
      probe.fillStyle = '#808080'
      probe.fillStyle = color
      const value = String(probe.fillStyle)
      const hex = /^#([0-9a-f]{6})$/i.exec(value)
      const fn = /rgba?\(([^)]+)\)/i.exec(value)
      if (hex) {
        const n = parseInt(hex[1], 16)
        rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
      } else if (fn) {
        const [r, g, b] = fn[1].split(',').map((part) => parseFloat(part))
        rgb = [r, g, b]
      }
    }
    parsed.set(color, rgb)
  }
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${Math.max(0, Math.min(1, alpha))})`
}

function readColours(): Colours {
  const style = getComputedStyle(document.documentElement)
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback
  return {
    ground: read('--color-ink-950', '#0b0b10'),
    card: read('--color-ink-900', '#15151c'),
    ink: read('--color-mist-100', '#ececf1'),
    muted: read('--color-mist-500', '#9a9aa8'),
    line: read('--color-ink-700', '#33333d'),
    accent: read('--color-accent-500', '#2dd4bf'),
  }
}

export const AtlasView = forwardRef<AtlasHandle, Props>(function AtlasView({ atlas, revision, selected, onSelect, onOpen, label, notesLabel, glow }, ref) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [marks, setMarks] = useState<Mark[]>([])
  const [colours, setColours] = useState<Colours | null>(null)
  const marksRef = useRef<Mark[]>([])
  const hover = useRef<number | null>(null)
  const raf = useRef(0)
  const drawRef = useRef<() => void>(() => undefined)
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const glowRef = useRef(glow)
  glowRef.current = glow
  const coloursRef = useRef<Colours | null>(null)
  coloursRef.current = colours
  const [cursor, setCursor] = useState('default')

  const wake = useCallback(() => {
    if (raf.current) return
    raf.current = requestAnimationFrame(() => {
      raf.current = 0
      drawRef.current()
    })
  }, [])

  useEffect(() => {
    const read = () => {
      parsed.clear()
      setColours(readColours())
    }
    read()
    window.addEventListener(THEME_EVENT, read)
    const scheme = window.matchMedia?.('(prefers-color-scheme: dark)')
    scheme?.addEventListener?.('change', read)
    return () => {
      window.removeEventListener(THEME_EVENT, read)
      scheme?.removeEventListener?.('change', read)
    }
  }, [])

  const measureCtx = useRef<CanvasRenderingContext2D | null>(null)
  const measure: Measure = useCallback((text, kind, size) => {
    if (!measureCtx.current) measureCtx.current = document.createElement('canvas').getContext('2d')
    const ctx = measureCtx.current
    if (!ctx) return text.length * size * 0.55
    ctx.font = `${FONTS[kind]} ${size}px ${FONT}`
    return Math.ceil(ctx.measureText(text).width)
  }, [])

  drawRef.current = () => {
    const element = canvas.current
    const area = box.current
    const c = coloursRef.current
    if (!element || !area || !c) return
    const w = area.clientWidth
    const h = area.clientHeight
    const now = performance.now()
    // Less motion asked for: flights land at once.
    atlas.instant = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const flying = atlas.frame(now, { w, h })
    const dpr = window.devicePixelRatio || 1
    if (element.width !== Math.round(w * dpr) || element.height !== Math.round(h * dpr)) {
      element.width = Math.round(w * dpr)
      element.height = Math.round(h * dpr)
    }
    const ctx = element.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    const plan = atlas.plan(hover.current ?? selectedRef.current, measure)
    if (!glowRef.current) for (const dot of plan.dots) dot.hub = false
    paint(ctx, plan, c)
    marksRef.current = plan.marks
    setMarks(plan.marks)
    // For tests: how near one looks, what is lit, the islands' colours, the glow.
    element.dataset.close = plan.close ? 'true' : 'false'
    element.dataset.zoom = atlas.scale.toFixed(5)
    element.dataset.closeness = atlas.closeness.toFixed(3)
    element.dataset.space = atlas.space
    element.dataset.lit = plan.dots.length && plan.dots.some((dot) => !dot.lit) ? String(plan.dots.filter((dot) => dot.lit).length) : ''
    element.dataset.colours = atlas.islands.map((island) => island.color).join(' ')
    element.dataset.glow = glowRef.current ? '1.00' : '0.00'
    if (flying || atlas.flight) wake()
  }

  useImperativeHandle(ref, () => ({
    fit: () => {
      atlas.fit(true, performance.now())
      wake()
    },
    zoomBy: (factor) => {
      atlas.zoomBy(factor, performance.now())
      wake()
    },
    flyToItem: (index) => {
      atlas.flyToItem(index, performance.now())
      wake()
    },
    flyToNote: (id) => {
      atlas.flyToNote(id, performance.now())
      wake()
    },
    wake,
  }))

  useEffect(() => wake(), [revision, selected, colours, glow, wake])

  useEffect(() => {
    const area = box.current
    if (!area) return
    const watch = new ResizeObserver(() => wake())
    watch.observe(area)
    return () => watch.disconnect()
  }, [wake])

  // A weight of the font that comes after the first frame measures wider: names measured anew once it is there.
  useEffect(() => {
    const fonts = document.fonts
    if (!fonts) return
    void Promise.all(Object.values(FONTS).map((weight) => fonts.load(`${weight} 13px ${FONT}`).catch(() => undefined))).then(() => wake())
    void fonts.ready.then(() => wake())
    fonts.addEventListener?.('loadingdone', wake)
    return () => fonts.removeEventListener?.('loadingdone', wake)
  }, [wake])

  useEffect(() => () => cancelAnimationFrame(raf.current), [])

  // Pointers: one moves the view, two zoom it; a press that did not move is a click.
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<{ x: number; y: number; camX: number; camY: number; scale: number; moved: boolean; spread: number; mid: { x: number; y: number } } | null>(null)

  const local = (event: { clientX: number; clientY: number }) => {
    const rect = box.current!.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  const activate = useCallback(
    (hit: Hit | null) => {
      if (!hit) return onSelect(null)
      if (hit.kind === 'note') {
        if (selectedRef.current === hit.id) onOpen(hit.id)
        else onSelect(hit.id)
        return
      }
      atlas.flyToItem(hit.index, performance.now())
      wake()
    },
    [atlas, onOpen, onSelect, wake],
  )

  const begin = () => {
    const list = [...pointers.current.values()]
    const mid = list.length >= 2 ? { x: (list[0].x + list[1].x) / 2, y: (list[0].y + list[1].y) / 2 } : list[0]
    const spread = list.length >= 2 ? Math.hypot(list[0].x - list[1].x, list[0].y - list[1].y) : 0
    gesture.current = { x: mid.x, y: mid.y, camX: atlas.camX, camY: atlas.camY, scale: atlas.scale, moved: gesture.current?.moved ?? false, spread, mid }
  }

  const onPointerDown = (event: React.PointerEvent) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    try {
      box.current?.setPointerCapture(event.pointerId)
    } catch {
      // A pointer the browser does not know as active (made up): followed without capture.
    }
    pointers.current.set(event.pointerId, local(event))
    if (pointers.current.size === 1) gesture.current = null
    begin()
  }

  const onPointerMove = (event: React.PointerEvent) => {
    const p = local(event)
    if (!pointers.current.has(event.pointerId)) {
      // Only the pointer over the map: light what lies under it.
      const hit = atlas.hit(p, marksRef.current)
      const id = hit?.kind === 'note' ? hit.id : null
      setCursor(hit ? 'pointer' : 'default')
      if (id !== hover.current) {
        hover.current = id
        wake()
      }
      return
    }
    pointers.current.set(event.pointerId, p)
    const g = gesture.current
    if (!g) return
    const list = [...pointers.current.values()]
    if (list.length >= 2 && g.spread > 0) {
      const spread = Math.hypot(list[0].x - list[1].x, list[0].y - list[1].y)
      atlas.camX = g.camX
      atlas.camY = g.camY
      atlas.scale = g.scale
      atlas.zoomAt(g.mid, g.scale * (spread / g.spread))
      g.moved = true
    } else {
      const dx = p.x - g.x
      const dy = p.y - g.y
      if (!g.moved && Math.hypot(dx, dy) < 6) return
      g.moved = true
      atlas.flight = null
      atlas.camX = g.camX - dx / atlas.scale
      atlas.camY = g.camY - dy / atlas.scale
      atlas.keepInView()
    }
    if (hover.current !== null) hover.current = null
    wake()
  }

  const onPointerUp = (event: React.PointerEvent) => {
    const had = pointers.current.delete(event.pointerId)
    const g = gesture.current
    if (pointers.current.size > 0) return begin()
    gesture.current = null
    if (!had || !g || g.moved || event.type === 'pointercancel') return
    activate(atlas.hit(local(event), marksRef.current))
  }

  useEffect(() => {
    const area = box.current
    if (!area) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = area.getBoundingClientRect()
      const factor = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0015))
      atlas.zoomAt({ x: event.clientX - rect.left, y: event.clientY - rect.top }, atlas.scale * factor)
      wake()
    }
    area.addEventListener('wheel', onWheel, { passive: false })
    return () => area.removeEventListener('wheel', onWheel)
  }, [atlas, wake])

  const onDoubleClick = (event: React.MouseEvent) => {
    const hit = atlas.hit(local(event), marksRef.current)
    if (hit?.kind === 'note') onOpen(hit.id)
  }

  return (
    <div
      ref={box}
      className="absolute inset-0 touch-none select-none"
      style={{ cursor }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => {
        if (hover.current !== null && !pointers.current.size) {
          hover.current = null
          wake()
        }
      }}
      onDoubleClick={onDoubleClick}
    >
      <canvas ref={canvas} tabIndex={0} className="absolute inset-0 h-full w-full outline-none" role="img" aria-label={label} data-testid="graph-canvas" />
      <div className="pointer-events-none absolute inset-0 overflow-hidden" data-testid="atlas-names">
        {colours &&
          marks.map((mark) => {
            const style = { left: mark.rect.x, top: mark.rect.y, width: mark.rect.w, height: mark.rect.h }
            if (mark.kind === 'band') {
              return (
                <span
                  key={`b:${mark.rect.x | 0}:${mark.rect.y | 0}`}
                  className="absolute flex items-center justify-center rounded-full text-[11px] font-semibold tabular-nums"
                  style={{ ...style, background: rgba(colours.card, 0.95), boxShadow: `inset 0 0 0 1px ${colours.line}`, color: colours.ink }}
                  data-testid="atlas-band"
                >
                  {mark.text}
                </span>
              )
            }
            if (mark.kind === 'pill') {
              return (
                <button
                  key={'p:' + mark.hit.kind + (mark.hit.kind === 'group' ? mark.hit.index : '')}
                  type="button"
                  tabIndex={0}
                  onClick={() => activate(mark.hit)}
                  className="absolute flex items-center gap-1.5 rounded-full px-2.5 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-accent-500"
                  style={{ ...style, background: rgba(colours.card, 0.94), boxShadow: `inset 0 0 0 1.2px ${rgba(mark.color, 0.75)}`, color: colours.ink }}
                  aria-label={`${mark.text}, ${notesLabel(mark.count)}`}
                  data-testid="atlas-pill"
                  data-name={mark.text}
                >
                  <span className="flex shrink-0 items-center justify-center" style={{ color: mark.color, width: mark.font + 1, height: mark.font + 1 }}>
                    <LookIcon name={mark.icon} fallback={ownMark(mark.icon)} className="h-full w-full" />
                  </span>
                  <span
                    className={'font-semibold ' + (mark.nameW >= 220 ? 'truncate' : '')}
                    style={{ fontSize: mark.font, lineHeight: `${PILL_LINE[mark.font]}px`, maxWidth: mark.nameW >= 220 ? 220 : undefined }}
                  >
                    {mark.text}
                  </span>
                  <span className="shrink-0 font-medium tabular-nums" style={{ fontSize: mark.font - 2, color: colours.muted }}>
                    {mark.count}
                  </span>
                </button>
              )
            }
            const size = mark.lit ? 13 : 11.5
            return (
              <button
                key={'n:' + (mark.hit.kind === 'note' ? mark.hit.id : '')}
                type="button"
                tabIndex={0}
                onClick={() => activate(mark.hit)}
                className="absolute flex items-center justify-center rounded-md whitespace-nowrap focus-visible:outline-2 focus-visible:outline-accent-500"
                style={{
                  ...style,
                  background: rgba(colours.ground, mark.dim ? 0.5 : 0.78),
                  boxShadow: mark.lit ? `inset 0 0 0 1.2px ${colours.accent}` : 'none',
                  color: colours.ink,
                  opacity: mark.dim ? 0.45 : 1,
                  fontSize: size,
                  lineHeight: `${NOTE_LINE[size]}px`,
                  fontWeight: mark.lit ? 700 : 500,
                }}
                aria-label={mark.full}
                aria-pressed={mark.lit}
                data-testid="atlas-note"
                data-name={mark.full}
              >
                {mark.text}
              </button>
            )
          })}
      </div>
    </div>
  )
})

function paint(ctx: CanvasRenderingContext2D, plan: Plan, c: Colours) {
  ctx.lineCap = 'round'
  for (const band of plan.bands) {
    const gradient = ctx.createLinearGradient(band.from.x, band.from.y, band.to.x, band.to.y)
    gradient.addColorStop(0, rgba(band.a, 0.55))
    gradient.addColorStop(1, rgba(band.b, 0.55))
    ctx.strokeStyle = gradient
    ctx.lineWidth = band.width
    ctx.beginPath()
    ctx.moveTo(band.from.x, band.from.y)
    ctx.quadraticCurveTo(band.control.x, band.control.y, band.to.x, band.to.y)
    ctx.stroke()
  }
  for (const group of plan.groups) {
    const dim = group.dim ? 0.55 : 1
    ctx.beginPath()
    ctx.arc(group.x, group.y, Math.max(group.r, 0.1), 0, Math.PI * 2)
    if (group.top) {
      ctx.fillStyle = rgba(c.ground, 0.82)
      ctx.fill()
    }
    const fill = ctx.createRadialGradient(group.x, group.y, 0, group.x, group.y, Math.max(group.r, 0.1))
    fill.addColorStop(0, rgba(group.color, (group.top ? 0.16 : 0.09) * dim))
    fill.addColorStop(1, rgba(group.color, (group.top ? 0.07 : 0.04) * dim))
    ctx.fillStyle = fill
    ctx.fill()
    ctx.strokeStyle = rgba(group.color, (group.top ? 0.55 : 0.35) * dim)
    ctx.lineWidth = group.top ? 1.4 : 1
    ctx.setLineDash(group.top ? [] : [3, 4])
    ctx.stroke()
  }
  ctx.setLineDash([])
  // The thin curves, one path for each brightness: thousands of links stay one stroke.
  const quiet = new Map<number, Plan['curves']>()
  for (const curve of plan.curves) {
    if (curve.lit) continue
    if (!quiet.has(curve.alpha)) quiet.set(curve.alpha, [])
    quiet.get(curve.alpha)!.push(curve)
  }
  ctx.lineWidth = 0.8
  for (const [alpha, curves] of quiet) {
    ctx.strokeStyle = rgba(c.muted, alpha)
    ctx.beginPath()
    for (const curve of curves) {
      ctx.moveTo(curve.from.x, curve.from.y)
      ctx.quadraticCurveTo(curve.control.x, curve.control.y, curve.to.x, curve.to.y)
    }
    ctx.stroke()
  }
  ctx.lineWidth = 1.8
  ctx.strokeStyle = rgba(c.accent, 0.9)
  ctx.beginPath()
  for (const curve of plan.curves) {
    if (!curve.lit) continue
    ctx.moveTo(curve.from.x, curve.from.y)
    ctx.quadraticCurveTo(curve.control.x, curve.control.y, curve.to.x, curve.to.y)
  }
  ctx.stroke()
  for (const dot of plan.dots) {
    if (dot.hub) {
      const g = dot.r * 2.6
      const glow = ctx.createRadialGradient(dot.x, dot.y, dot.r, dot.x, dot.y, g)
      glow.addColorStop(0, rgba(dot.color, 0.35))
      glow.addColorStop(1, rgba(dot.color, 0))
      ctx.fillStyle = glow
      ctx.beginPath()
      ctx.arc(dot.x, dot.y, g, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.fillStyle = rgba(dot.color, dot.lit ? 0.95 : 0.22)
    ctx.beginPath()
    ctx.arc(dot.x, dot.y, dot.r, 0, Math.PI * 2)
    ctx.fill()
    if (dot.focus) {
      ctx.strokeStyle = c.accent
      ctx.lineWidth = 2.2
      ctx.beginPath()
      ctx.arc(dot.x, dot.y, dot.r + 5, 0, Math.PI * 2)
      ctx.stroke()
    }
  }
}
