/**
 * A design from nexdesign in a page ("Einfügen › Design"): the picture the page keeps, when it was taken, "In nexdesign
 * öffnen" and, for whoever may write the page, "Auffrischen" (only with nexdesign connected, else a sentence saying so)
 * and "Design entfernen" (the block goes, the design stays). A snapshot: a new picture only on a click, over the
 * connection of the one who clicks. When the design is gone or nexdesign cannot be reached, the block says so and
 * keeps the picture it had. The name is shown as text only.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Symbol } from '../components/Symbol'
import { designProblem, designsApi, useDesignsConnected } from './api'
import { designOf, designPage, type PlacedDesign } from './line'

type Props = {
  href: string
  name: string
  /** The address of the picture the page keeps; empty while it is not known (or the file is gone). */
  picture: string
  /** The page may be written here (the editor): "Auffrischen" and "Design entfernen". */
  note?: string
  onRefreshed?: (made: PlacedDesign) => void
  onRemove?: () => void
}

const QUIET = 'inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-mist-300 hover:bg-ink-850 hover:text-mist-100 disabled:opacity-50'

export function DesignBlock({ href, name, picture, note, onRefreshed, onRemove }: Props) {
  const { t, i18n } = useTranslation()
  const address = designOf(href)
  const editable = note !== undefined && !!onRefreshed
  const connected = useDesignsConnected()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [broken, setBroken] = useState(false)
  if (!address) return null
  const page = designPage(href)
  const taken = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(address.at)

  const refresh = async () => {
    if (note === undefined || !onRefreshed) return
    setBusy(true)
    setProblem('')
    try {
      const made = await designsApi.place(note, address.design, href)
      setBroken(false)
      onRefreshed(made)
    } catch (error) {
      // The block keeps the last picture and says why there is no new one.
      setProblem(designProblem(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className="nn-design-block my-1 flex max-w-[560px] flex-col overflow-hidden rounded-xl border border-ink-700 bg-ink-900 text-mist-200" data-testid="design-block">
      <a href={page} target="_blank" rel="noopener noreferrer" className="block bg-ink-850" aria-label={t('designs.open')} data-testid="design-picture-link">
        {picture && !broken ? (
          <img src={picture} alt={name} className="block max-h-[360px] w-full object-contain" loading="lazy" draggable={false} onError={() => setBroken(true)} data-testid="design-picture" />
        ) : (
          <span className="flex h-24 items-center justify-center text-mist-500">
            <Symbol name="image" className="h-7 w-7" />
          </span>
        )}
      </a>
      <span className="flex min-w-0 flex-col gap-0.5 px-3 pt-2 pb-1">
        <span className="truncate text-sm font-semibold text-mist-100" data-testid="design-name">
          {name}
        </span>
        <span className="text-xs text-mist-500" data-testid="design-taken">
          {t('designs.taken', { when: taken })}
        </span>
        {busy && (
          <span className="text-xs text-mist-400" role="status" data-testid="design-loading">
            {t('designs.loading')}
          </span>
        )}
        {problem && (
          <span className="text-xs text-warn-400" role="alert" data-testid="design-problem">
            {problem}
          </span>
        )}
        {editable && connected === false && (
          <span className="text-xs text-mist-500" data-testid="design-not-connected">
            {t('designs.notConnected')}
          </span>
        )}
      </span>
      <span className="flex flex-wrap justify-end gap-1 border-t border-ink-700 px-2 py-1">
        {editable && connected === true && (
          <button type="button" className={QUIET} disabled={busy} onClick={() => void refresh()} data-testid="design-refresh">
            <Symbol name="refresh" className={'h-3.5 w-3.5' + (busy ? ' animate-spin' : '')} />
            {t('designs.refresh')}
          </button>
        )}
        <a href={page} target="_blank" rel="noopener noreferrer" className={QUIET} data-testid="design-open">
          <Symbol name="open" className="h-3.5 w-3.5" />
          {t('designs.open')}
        </a>
        {editable && onRemove && (
          <button type="button" className={QUIET} disabled={busy} onClick={onRemove} data-testid="design-remove">
            <Symbol name="trash" className="h-3.5 w-3.5" />
            {t('designs.remove')}
          </button>
        )}
      </span>
    </span>
  )
}
