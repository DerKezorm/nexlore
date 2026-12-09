/**
 * Designs from nexdesign in the iPhone app's editor (`designs/line.ts`, nexlore-ios, docs/editor-bruecke.md): the
 * live preview leaves a holder for each design's paragraph (`editor/live.ts`), and here each gets its block, as the
 * note page's `DesignWidgets` give theirs. The editor knows no server: "Auffrischen" asks the app (`design` with
 * `action: 'refresh'`), which takes the new picture over its device key and answers with the placed design or why
 * not; "In nexdesign öffnen" goes to the app as a web link; "Design entfernen" takes the paragraph out here.
 *
 * What the block offers the app says (`DesignOptions`): without them a design shows its picture, its name and
 * "In nexdesign öffnen" only.
 */
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { Symbol } from '../components/Symbol'
import { designOf, designPage, type PlacedDesign } from '../designs/line'

export type DesignOptions = {
  /** The page may be written: "Design entfernen", and "Auffrischen" when nexdesign is connected too. */
  writable?: boolean
  /** Whether nexdesign is connected to the account: true, false, or null/absent while not known. */
  connected?: boolean | null
  /** "Design" in the "/" menu: the app opens its dialog ("Einfügen › Design"). */
  insert?: boolean
}

/** What the app answers to a refresh: the placed design, or why there is none (a server code or a sentence). */
export type RefreshAnswer = { placed: PlacedDesign } | { problem: string }

type Holder = { holder: HTMLElement; href: string; name: string; picture: string }

const QUIET =
  'inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-mist-300 hover:bg-ink-850 hover:text-mist-100 disabled:opacity-50'

/** The holders the live preview left in the editor, as they are now. */
function holdersIn(root: HTMLElement): Holder[] {
  return [...root.querySelectorAll<HTMLElement>('.nx-embed-design[data-href]')].map((holder) => ({
    holder,
    href: holder.dataset.href ?? '',
    name: holder.dataset.name ?? '',
    picture: holder.dataset.picture ?? '',
  }))
}

type BlockProps = {
  href: string
  name: string
  picture: string
  options: DesignOptions
  refresh: (href: string) => Promise<RefreshAnswer>
  open: (page: string) => void
  remove: () => void
}

export function AppDesignBlock({ href, name, picture, options, refresh, open, remove }: BlockProps) {
  const { t, i18n } = useTranslation()
  const address = designOf(href)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [broken, setBroken] = useState(false)
  useEffect(() => setBroken(false), [picture])
  if (!address) return null
  const page = designPage(href)
  const writable = !!options.writable
  const taken = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(address.at)

  const again = async () => {
    setBusy(true)
    setProblem('')
    try {
      const answer = await refresh(href)
      // The block keeps the last picture and says why there is no new one.
      if ('problem' in answer) setProblem(answer.problem)
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className="nn-design-block my-1 flex max-w-[560px] flex-col overflow-hidden rounded-xl border border-ink-700 bg-ink-900 text-mist-200" data-testid="design-block">
      <span className="block bg-ink-850" role="img" aria-label={name}>
        {picture && !broken ? (
          <img src={picture} alt={name} className="block max-h-[360px] w-full object-contain" draggable={false} onError={() => setBroken(true)} data-testid="design-picture" />
        ) : (
          <span className="flex h-24 items-center justify-center text-mist-500">
            <Symbol name="image" className="h-7 w-7" />
          </span>
        )}
      </span>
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
        {writable && options.connected === false && (
          <span className="text-xs text-mist-500" data-testid="design-not-connected">
            {t('designs.notConnected')}
          </span>
        )}
      </span>
      <span className="flex flex-wrap justify-end gap-1 border-t border-ink-700 px-2 py-1">
        {writable && options.connected === true && (
          <button type="button" className={QUIET} disabled={busy} onClick={() => void again()} data-testid="design-refresh">
            <Symbol name="refresh" className={'h-3.5 w-3.5' + (busy ? ' animate-spin' : '')} />
            {t('designs.refresh')}
          </button>
        )}
        <button type="button" className={QUIET} onClick={() => open(page)} data-testid="design-open">
          <Symbol name="open" className="h-3.5 w-3.5" />
          {t('designs.open')}
        </button>
        {writable && (
          <button type="button" className={QUIET} disabled={busy} onClick={remove} data-testid="design-remove">
            <Symbol name="trash" className="h-3.5 w-3.5" />
            {t('designs.remove')}
          </button>
        )}
      </span>
    </span>
  )
}

type Props = {
  /** Where the editor draws (holders come and go as ProseMirror draws its decorations). */
  host: HTMLElement
  options: DesignOptions
  refresh: (holder: HTMLElement, href: string) => Promise<RefreshAnswer>
  open: (page: string) => void
  remove: (holder: HTMLElement) => void
}

/** Every design's block in its holder, by portals out of one root beside the editor. */
export function AppDesigns({ host, options, refresh, open, remove }: Props) {
  const [holders, setHolders] = useState<Holder[]>(() => holdersIn(host))
  useEffect(() => {
    const look = () => {
      const found = holdersIn(host)
      setHolders((before) =>
        before.length === found.length && before.every((item, at) => item.holder === found[at].holder && item.picture === found[at].picture) ? before : found,
      )
    }
    look()
    const watcher = new MutationObserver(look)
    watcher.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-picture'] })
    return () => watcher.disconnect()
  }, [host])
  return (
    <>
      {holders.map((item, index) =>
        createPortal(
          <AppDesignBlock
            href={item.href}
            name={item.name}
            picture={item.picture}
            options={options}
            refresh={(href) => refresh(item.holder, href)}
            open={open}
            remove={() => remove(item.holder)}
          />,
          item.holder,
          `design:${index}:${item.href}:${item.picture}`,
        ),
      )}
    </>
  )
}
