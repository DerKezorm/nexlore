/**
 * The symbol of a space or folder: since 1.22.0 one of the kit's catalogue (a lucide name, ui 1.7.0), drawn by the
 * kit's `SymbolMark`. Without one, or with a name the catalogue does not hold (a lucide name moved from before that it
 * lacks), nexlore's own mark stands in (`fallback`: the space, the folder, the templates …), drawn as before.
 */
import { isSymbol, SymbolMark } from '../vendor/nexui'
import { Symbol, type SymbolName } from './Symbol'

export function LookIcon({ name, fallback = 'folder', className = 'h-4 w-4' }: { name: string | null | undefined; fallback?: SymbolName; className?: string }) {
  if (isSymbol(name)) return <SymbolMark name={name} className={className} />
  return <Symbol name={fallback} className={className} />
}

