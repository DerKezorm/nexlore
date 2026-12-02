/**
 * The symbols of the kit's catalogue (ui 1.7.0, lucide-react) as paths, for the map's canvas, which draws them with
 * Path2D where the page draws them as `SymbolMark`. Since 1.22.0 they come from the drawing lucide-react itself carries
 * (its `iconNode`), every element turned into a path that means the same; nothing is loaded any more.
 */
import { symbolIcon } from '../vendor/nexui'

type Attributes = Record<string, string | number | undefined>
type IconNode = [string, Attributes][]

const n = (value: string | number | undefined) => Number(value ?? 0)
const f = (value: number) => String(Math.round(value * 1000) / 1000)

/** One element of lucide (path, circle, ellipse, rect, line, polyline, polygon) as the `d` of a path. */
export function toPath(tag: string, a: Attributes): string {
  switch (tag) {
    case 'path':
      return String(a.d ?? '')
    case 'circle':
    case 'ellipse': {
      const rx = n(a.rx ?? a.r)
      const ry = n(a.ry ?? a.r)
      const cx = n(a.cx)
      const cy = n(a.cy)
      return `M${f(cx - rx)} ${f(cy)}a${f(rx)} ${f(ry)} 0 1 0 ${f(2 * rx)} 0a${f(rx)} ${f(ry)} 0 1 0 ${f(-2 * rx)} 0`
    }
    case 'rect': {
      const x = n(a.x)
      const y = n(a.y)
      const w = n(a.width)
      const h = n(a.height)
      const rx = Math.min(n(a.rx ?? a.ry), w / 2)
      const ry = Math.min(n(a.ry ?? a.rx), h / 2)
      if (!rx && !ry) return `M${f(x)} ${f(y)}h${f(w)}v${f(h)}h${f(-w)}Z`
      return (
        `M${f(x + rx)} ${f(y)}h${f(w - 2 * rx)}a${f(rx)} ${f(ry)} 0 0 1 ${f(rx)} ${f(ry)}v${f(h - 2 * ry)}` +
        `a${f(rx)} ${f(ry)} 0 0 1 ${f(-rx)} ${f(ry)}h${f(-(w - 2 * rx))}a${f(rx)} ${f(ry)} 0 0 1 ${f(-rx)} ${f(-ry)}` +
        `v${f(-(h - 2 * ry))}a${f(rx)} ${f(ry)} 0 0 1 ${f(rx)} ${f(-ry)}Z`
      )
    }
    case 'line':
      return `M${f(n(a.x1))} ${f(n(a.y1))}L${f(n(a.x2))} ${f(n(a.y2))}`
    case 'polyline':
    case 'polygon': {
      const points = String(a.points).trim().split(/[\s,]+/).map(Number)
      let d = ''
      for (let i = 0; i + 1 < points.length; i += 2) d += `${i ? 'L' : 'M'}${f(points[i])} ${f(points[i + 1])}`
      return tag === 'polygon' ? d + 'Z' : d
    }
    default:
      throw new Error(`unknown element ${tag}`)
  }
}

const cache = new Map<string, string[] | null>()

/**
 * The paths of a symbol of the catalogue in lucide's 24 box; undefined for a name it does not hold. lucide-react's
 * icon is a `forwardRef` whose render hands its drawing (`iconNode`) to its inner `Icon`: that is read once per name.
 */
export function symbolPaths(name: string): string[] | undefined {
  let found = cache.get(name)
  if (found === undefined) {
    const icon = symbolIcon(name) as unknown as { render?: (props: object, ref: null) => { props?: { iconNode?: IconNode } } } | null
    const nodes = icon?.render?.({}, null)?.props?.iconNode
    found = nodes ? nodes.map(([tag, attributes]) => toPath(tag, attributes)) : null
    cache.set(name, found)
  }
  return found ?? undefined
}
