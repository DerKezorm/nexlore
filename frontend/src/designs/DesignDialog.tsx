/**
 * "Einfügen › Design" (module verbinden 0.5.0): the designs nexdesign lets the connection read (the ones changed last,
 * or by words), each with the small picture of its first page and its name; "Einfügen" puts the chosen one into the
 * page as its picture with a link (`designs/line.ts`). Without nexdesign connected the dialog says so and leads to the
 * card of nexdesign under Mein Konto › Verbindungen. Names are shown as text only.
 */
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'

import { ApiError } from '../api/client'
import { Symbol } from '../components/Symbol'
import { showModalOnce } from '../lib/dialog'
import { SearchField } from '../vendor/nexui'
import { CONNECTION_CARD, designProblem, designsApi, type FoundDesign } from './api'
import type { PlacedDesign } from './line'

/** How long the dialog waits after the last key before it asks nexdesign. */
const PAUSE_MS = 250

const QUIET = 'rounded-full px-4 py-1.5 text-sm text-mist-300 hover:bg-ink-850 disabled:opacity-50'
const ACCENT = 'rounded-full bg-accent-500 px-4 py-1.5 text-sm font-semibold text-on-accent hover:bg-accent-400 disabled:opacity-50'

function Thumb({ design }: { design: FoundDesign }) {
  const [broken, setBroken] = useState(false)
  return broken ? (
    <span className="flex h-12 w-16 shrink-0 items-center justify-center rounded-md bg-ink-850 text-mist-600">
      <Symbol name="image" className="h-4 w-4" />
    </span>
  ) : (
    <img src={designsApi.pictureUrl(design.id)} alt="" loading="lazy" className="h-12 w-16 shrink-0 rounded-md bg-white object-contain" onError={() => setBroken(true)} data-testid="design-thumb" />
  )
}

export function DesignDialog({ note, onPlaced, onClose }: { note: string; onPlaced: (made: PlacedDesign) => void; onClose: () => void }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [connected, setConnected] = useState<boolean | null>(null)
  const [words, setWords] = useState('')
  const [found, setFound] = useState<{ words: string; designs: FoundDesign[]; more: boolean } | null>(null)
  const [chosen, setChosen] = useState<FoundDesign | null>(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const asked = useRef(0)

  useEffect(() => {
    showModalOnce(dialog.current)
    designsApi.status().then(
      (answer) => setConnected(answer.connected),
      () => setConnected(false),
    )
  }, [])

  useEffect(() => {
    if (!connected) return
    const typed = words.trim()
    const number = ++asked.current
    const timer = setTimeout(() => {
      designsApi.search(typed).then(
        (answer) => {
          if (number !== asked.current) return
          setProblem('')
          setFound({ words: typed, ...answer })
        },
        (error) => {
          if (number !== asked.current) return
          if (error instanceof ApiError && error.code === 'nexdesign_not_connected') setConnected(false)
          setProblem(designProblem(error))
        },
      )
    }, PAUSE_MS)
    return () => clearTimeout(timer)
  }, [words, connected])

  const take = async () => {
    if (!chosen) return
    setBusy(true)
    setProblem('')
    try {
      onPlaced(await designsApi.place(note, chosen.id))
      onClose()
    } catch (error) {
      setProblem(designProblem(error))
    } finally {
      setBusy(false)
    }
  }

  const shown = found?.words === words.trim() ? found : null
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}
      onClick={(event) => event.target === dialog.current && !busy && onClose()}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-2xl border border-ink-700 bg-ink-900 p-0 text-mist-200 shadow-2xl backdrop:bg-scrim"
      data-testid="design-dialog"
    >
      <div className="p-5">
        <h2 id={titleId} className="text-base font-semibold text-mist-100">
          {t('designs.dialog.title')}
        </h2>
        {connected === false ? (
          <>
            <p className="mt-3 text-sm text-mist-300" data-testid="design-not-connected">
              {t('designs.dialog.notConnected')}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={onClose} className={QUIET}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className={ACCENT}
                data-testid="design-to-connections"
                onClick={() => {
                  onClose()
                  navigate(CONNECTION_CARD)
                }}
              >
                {t('designs.dialog.toConnections')}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="mt-3">
              <SearchField value={words} onValue={setWords} label={t('designs.dialog.search')} placeholder={t('designs.dialog.placeholder')} maxLength={200} disabled={connected === null} autoFocus />
            </div>
            <p className="mt-2 text-xs text-mist-500">{t('designs.dialog.hint')}</p>
            {problem && (
              <p className="mt-2 text-sm text-bad-400" role="alert" data-testid="design-dialog-problem">
                {problem}
              </p>
            )}
            {shown && shown.designs.length === 0 && !problem && (
              <div className="mt-3 rounded-xl border border-ink-700 px-3 py-4 text-center" data-testid="design-none">
                {shown.words ? (
                  <p className="text-sm text-mist-400">{t('designs.dialog.noHits')}</p>
                ) : (
                  <>
                    <p className="text-sm font-semibold text-mist-200">{t('designs.dialog.noneTitle')}</p>
                    <p className="mt-1 text-sm text-mist-400">{t('designs.dialog.noneText')}</p>
                  </>
                )}
              </div>
            )}
            {shown && shown.designs.length > 0 && (
              <ul className="nn-scroll mt-2 flex max-h-72 flex-col gap-0.5 overflow-y-auto" role="listbox" aria-label={t('designs.dialog.search')} data-testid="design-results">
                {shown.designs.map((design) => (
                  <li key={design.id} role="option" aria-selected={chosen?.id === design.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setProblem('')
                        setChosen(design)
                      }}
                      className={'flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-ink-850 ' + (chosen?.id === design.id ? 'bg-accent-500/15 text-accent-300' : 'text-mist-200')}
                      data-testid="design-result"
                    >
                      <Thumb design={design} />
                      <span className="min-w-0 flex-1 truncate">{design.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {shown?.more && <p className="mt-2 text-xs text-mist-500" data-testid="design-more">{t('designs.dialog.more')}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" disabled={busy} onClick={onClose} className={QUIET}>
                {t('common.cancel')}
              </button>
              <button type="button" disabled={!chosen || busy} onClick={() => void take()} className={ACCENT} data-testid="design-insert">
                {t('designs.dialog.insert')}
              </button>
            </div>
          </>
        )}
      </div>
    </dialog>
  )
}
