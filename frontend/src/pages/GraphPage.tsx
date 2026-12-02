/**
 * The map: the atlas of one space (`graph/atlas.ts`, the same as nexlore-ios's map since 01.12.2026). One space is
 * always fitted in view; the chooser on top switches it, and the choice is kept in this browser. Its folders (or tags,
 * or topics) are islands, a search on top flies to any note, in its space. A click on a note lights it and its
 * neighbours and shows its card with „Öffnen“; the legend lists the islands and the spaces this one links to.
 *
 * Keys while nothing is typed into: [ and ] the space before and after, 0 the whole space, + and − zoom, arrows move,
 * Escape closes the card.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useSearchParams } from 'react-router-dom'

import { graphApi, vaultApi, type Cloud, type Found, type Links } from '../api/client'
import { LookIcon } from '../components/LookIcon'
import { Sidebar } from '../components/Sidebar'
import { Symbol } from '../components/Symbol'
import { Atlas, chooseSpace, type AtlasData, type Style } from '../graph/atlas'
import { AtlasView, type AtlasHandle } from '../graph/AtlasView'
import { folderColor, mapColours, slotColor, spaceColor } from '../graph/palette'
import { homeSpace } from '../lib/everyday'
import { lookOf, ownMark } from '../lib/looks'
import { formatDate } from '../lib/markdown'
import { askNewNote } from '../lib/newNote'
import { useThemeVersion } from '../lib/theme'
import { askVaultAction } from '../lib/vaultActions'
import { folderOf, noteUrl } from '../lib/vault'
import { useStore } from '../state/store'
import { useAuth } from '../state/auth'

const CLOUD_KEY = 'nexlore.graph.cloud'
const SPACE_KEY = 'nexlore.map.space'
const CLOUDS: Cloud[] = ['folders', 'tags', 'topics']
const FIRST_STEP = 'inline-flex items-center gap-2 rounded-full bg-accent-500 px-4 py-2 text-sm font-semibold text-on-accent hover:bg-accent-400'
const GLASS = 'border border-ink-700 bg-ink-900/85 backdrop-blur'

function stored(key: string): string {
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}

function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Then it holds until the page is left.
  }
}

type Chosen = { id: number; path: string; title: string }

export function GraphPage() {
  const { t } = useTranslation()
  const { me } = useAuth()
  const { spaces, generation, status, scan, looks } = useStore()
  const home = homeSpace(spaces, me?.appearance?.home_space)
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const view = useRef<AtlasHandle>(null)
  const atlas = useRef(new Atlas()).current
  const themed = useThemeVersion()

  const [cloud, setCloudState] = useState<Cloud>(() => {
    const value = stored(CLOUD_KEY) as Cloud
    return CLOUDS.includes(value) ? value : 'folders'
  })
  const [kept, setKept] = useState(() => stored(SPACE_KEY))
  const [counts, setCounts] = useState<Record<string, number> | null>(null)
  const [data, setData] = useState<(AtlasData & { working?: boolean }) | null>(null)
  const [failed, setFailed] = useState(false)
  const [revision, setRevision] = useState(0)
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const [links, setLinks] = useState<Links | null>(null)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<Found[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [menu, setMenu] = useState(false)
  const [hintOpen, setHintOpen] = useState(true)
  const [reload, setReload] = useState(0)
  /** A note or folder asked for before its space is laid out: flown to once it is. */
  const waiting = useRef<{ note?: string; folder?: string } | null>(null)
  const legend = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const chips = useRef<HTMLDivElement>(null)
  const searchField = useRef<HTMLInputElement>(null)

  const names = useMemo(() => spaces.map((space) => space.name), [spaces])
  const space = counts ? chooseSpace(kept, names, counts) : null
  const withNotes = useMemo(() => names.filter((name) => (counts?.[name] ?? 0) > 0), [names, counts])

  const spaceLook = useCallback(
    (name: string) => {
      const index = names.indexOf(name)
      const look = lookOf(looks, name)
      return { color: look.color ?? spaceColor(Math.max(0, index)), icon: look.icon }
    },
    // The colours follow the theme.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [looks, names, themed],
  )

  // The chooser's counts: with every change of the vault.
  useEffect(() => {
    let live = true
    graphApi.atlasSpaces().then(
      (answer) => live && setCounts(answer.counts),
      () => live && setCounts((known) => known ?? {}),
    )
    return () => {
      live = false
    }
  }, [generation, names])

  // The space itself; topics still being worked out are asked again in a while.
  useEffect(() => {
    if (!space) return
    let live = true
    let again = 0
    setFailed(false)
    const load = () =>
      graphApi.atlas(space, cloud).then(
        (answer) => {
          if (!live) return
          setData(answer)
          if (answer.status === 'building' || answer.working) again = window.setTimeout(load, 3000)
        },
        () => live && setFailed(true),
      )
    void load()
    return () => {
      live = false
      window.clearTimeout(again)
    }
  }, [space, cloud, generation, reload])

  const style = useMemo<Style>(
    () => ({
      space: spaceLook,
      folder: (path) => {
        const look = lookOf(looks, path)
        // As in the sidebar: the templates and the daily notes have a symbol of their own, unless one is chosen.
        const [name, ...rest] = path.split('/')
        const own = spaces.find((one) => one.name === name)
        const inside = rest.join('/')
        const special = !own ? null : inside === (own.template_folder ?? 'Templates') ? 'template' : inside === (own.daily_folder ?? 'Daily') ? 'calendar' : null
        return { color: look.color ?? folderColor(path, true), icon: look.icon ?? special }
      },
      slot: slotColor,
      grey: mapColours().grey,
      label: (kind, name) =>
        kind === 'tag' ? '#' + name : kind === 'untagged' ? t('graph.untagged') : kind === 'recent' ? t('graph.recent') : kind === 'unsorted' ? t('graph.unsorted') : name,
    }),
    // A new theme gives new colours.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [looks, spaceLook, spaces, t, themed],
  )

  // Built anew with every answer, look and theme; a note or folder that waited is flown to now.
  useEffect(() => {
    if (!data || data.space !== space || data.cloud !== cloud) return
    atlas.build(data, style)
    const want = waiting.current
    if (want?.note) {
      const item = atlas.tree?.items.find((one) => one.kind === 'note' && one.path === want.note)
      if (item?.note != null) {
        atlas.pending = item.note
        setChosen({ id: item.note, path: item.path, title: item.name })
      }
      waiting.current = null
    } else if (want?.folder) {
      const index = atlas.tree?.byKey.get(want.folder.includes('/') ? 'f:' + want.folder : 's:' + want.folder)
      waiting.current = null
      if (index !== undefined && want.folder.includes('/')) window.setTimeout(() => view.current?.flyToItem(index), 50)
    }
    setRevision((value) => value + 1)
  }, [data, style, atlas, space, cloud])

  // The chosen note left the map (another space, gone): its card goes too.
  useEffect(() => {
    if (chosen && data && data.space === space && atlas.tree && !atlas.tree.byNote.has(chosen.id)) setChosen(null)
  }, [revision, chosen, data, space, atlas])

  // The card's links and backlinks.
  useEffect(() => {
    setLinks(null)
    if (!chosen) return
    let live = true
    vaultApi.links(chosen.path).then((answer) => live && setLinks(answer), () => undefined)
    return () => {
      live = false
    }
  }, [chosen])

  const keep = (name: string) => {
    setKept(name)
    remember(SPACE_KEY, name)
  }

  const choose = useCallback(
    (name: string) => {
      setMenu(false)
      if (name === space) {
        view.current?.fit()
        return
      }
      keep(name)
      setChosen(null)
    },
    [space],
  )

  const setCloud = (next: Cloud) => {
    setCloudState(next)
    remember(CLOUD_KEY, next)
    setMenu(false)
  }

  /** A note from anywhere (search, sidebar, a backlink on the card): its space comes up, the map flies there. */
  const show = useCallback(
    (path: string, title?: string) => {
      const name = path.split('/')[0]
      const item = name === space ? atlas.tree?.items.find((one) => one.kind === 'note' && one.path === path) : undefined
      if (!item || item.note === null) {
        waiting.current = { note: path }
        if (name !== space) keep(name)
        return
      }
      setChosen({ id: item.note, path, title: title ?? item.name })
      view.current?.flyToNote(item.note)
    },
    [space, atlas],
  )

  const flyToFolder = useCallback(
    (path: string) => {
      const name = path.split('/')[0]
      if (name !== space || cloud !== 'folders' || !atlas.tree) {
        waiting.current = { folder: path }
        if (cloud !== 'folders') setCloud('folders')
        if (name !== space) keep(name)
        return
      }
      const index = atlas.tree.byKey.get('f:' + path)
      if (index === undefined) view.current?.fit()
      else view.current?.flyToItem(index)
    },
    [space, cloud, atlas],
  )

  // ?focus=<note> (the search of the header) and ?folder=<folder> ("Show in the graph") land here.
  const focusParam = params.get('focus')
  const folderParam = params.get('folder')
  useEffect(() => {
    if (!counts || (!focusParam && !folderParam)) return
    if (focusParam) show(focusParam)
    else if (folderParam) flyToFolder(folderParam)
    setParams({}, { replace: true })
  }, [focusParam, folderParam, counts, show, flyToFolder, setParams])

  // The search: notes of every readable space by their title.
  useEffect(() => {
    const words = query.trim()
    if (!words) {
      setFound(null)
      return
    }
    let live = true
    const timer = window.setTimeout(() => {
      vaultApi.find(words, undefined, 8).then(
        (answer) => live && setFound(answer.filter((hit) => !/^[^/]+\/(Eingang|Inbox)\.md$/.test(hit.path))),
        () => live && setFound([]),
      )
    }, 150)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [query])

  const closeSearch = () => {
    setQuery('')
    setSearching(false)
  }

  // Room for the head on top and the legend: beside the map in a wide window, below it in a tall one.
  useEffect(() => {
    const place = () => {
      const main = head.current?.parentElement
      if (!main) return
      const w = main.clientWidth
      const h = main.clientHeight
      const box = legend.current?.getBoundingClientRect()
      const shownLegend = !!box && box.width > 0
      atlas.topRoom = (head.current?.firstElementChild?.getBoundingClientRect().height ?? 40) + 24
      const beside = shownLegend && w > h * 1.05
      atlas.leftRoom = beside ? box!.width + 28 : 0
      atlas.bottomRoom = !shownLegend ? 64 : beside ? 24 : box!.height + 28
      atlas.needsFit = true
      view.current?.wake()
    }
    place()
    const watch = new ResizeObserver(place)
    if (head.current?.parentElement) watch.observe(head.current.parentElement)
    if (legend.current) watch.observe(legend.current)
    return () => watch.disconnect()
  }, [atlas, revision])

  // The chosen chip in sight in a row wider than its room.
  useEffect(() => {
    chips.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'center' })
  }, [space, counts])

  // Keys while nothing is typed into.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (target?.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return
      const step = (by: number) => {
        if (!space || !withNotes.length) return
        const at = withNotes.indexOf(space)
        choose(withNotes[(at + by + withNotes.length) % withNotes.length])
      }
      const pan = (dx: number, dy: number) => {
        atlas.flight = null
        atlas.camX += dx / atlas.scale
        atlas.camY += dy / atlas.scale
        atlas.keepInView()
        view.current?.wake()
      }
      const actions: Record<string, () => void> = {
        '[': () => step(-1),
        ']': () => step(1),
        '0': () => view.current?.fit(),
        '+': () => view.current?.zoomBy(1.5),
        '=': () => view.current?.zoomBy(1.5),
        '-': () => view.current?.zoomBy(1 / 1.5),
        ArrowLeft: () => pan(-80, 0),
        ArrowRight: () => pan(80, 0),
        ArrowUp: () => pan(0, -80),
        ArrowDown: () => pan(0, 80),
        Escape: () => setChosen(null),
      }
      const act = actions[event.key]
      if (!act) return
      event.preventDefault()
      act()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [space, withNotes, choose, atlas])

  const select = useCallback(
    (id: number | null) => {
      if (id === null) return setChosen(null)
      const index = atlas.tree?.byNote.get(id)
      const item = index === undefined ? null : atlas.tree!.items[index]
      if (item) setChosen({ id, path: item.path, title: item.name })
    },
    [atlas],
  )

  const total = withNotes.reduce((sum, name) => sum + (counts?.[name] ?? 0), 0)
  const shown = data && data.space === space && data.cloud === cloud ? data : null
  const islands = shown ? atlas.islands : []
  const elsewhere = shown ? atlas.elsewhere : []

  const spaceMark = (name: string) => {
    const look = spaceLook(name)
    return look.icon ? (
      <span style={{ color: look.color }} className="flex shrink-0">
        <LookIcon name={look.icon} className="h-4 w-4" />
      </span>
    ) : (
      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: look.color }} />
    )
  }

  const cloudSwitch = (
    <div className={'inline-flex shrink-0 rounded-full p-0.5 text-sm ' + GLASS} role="radiogroup" aria-label={t('graph.clouds')}>
      {CLOUDS.map((key) => (
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={cloud === key}
          onClick={() => setCloud(key)}
          className={'rounded-full px-3 py-1 font-medium ' + (cloud === key ? 'bg-accent-500/15 text-accent-400' : 'text-mist-400 hover:text-mist-100')}
        >
          {t(`graph.cloud.${key}`)}
        </button>
      ))}
    </div>
  )

  const searchBox = (
    <label className={'flex min-w-0 items-center gap-2 rounded-full px-3 py-1.5 text-sm ' + GLASS}>
      <Symbol name="search" className="h-4 w-4 shrink-0 text-mist-500" />
      <input
        ref={searchField}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') closeSearch()
          if (event.key === 'Enter' && found?.[0]) {
            show(found[0].path, found[0].title)
            closeSearch()
          }
        }}
        placeholder={t('graph.atlas.searchPlaceholder')}
        aria-label={t('graph.atlas.search')}
        className="min-w-0 flex-1 bg-transparent text-mist-100 outline-none placeholder:text-mist-500"
        data-testid="atlas-search"
      />
      {query && (
        <button type="button" onClick={() => setQuery('')} aria-label={t('graph.atlas.clear')} className="rounded-full text-mist-500 hover:text-mist-100">
          <Symbol name="close" className="h-3.5 w-3.5" />
        </button>
      )}
    </label>
  )

  return (
    <>
      <Sidebar activeNote={chosen?.path ?? null} activeFolder={null} onNote={(path) => show(path)} onFolder={flyToFolder} />
      <main className="relative min-w-0 flex-1 overflow-hidden bg-ink-950">
        <h1 className="sr-only">{t('graph.heading')}</h1>
        {shown && (
          <AtlasView
            ref={view}
            atlas={atlas}
            revision={revision}
            selected={chosen?.id ?? null}
            onSelect={select}
            onOpen={(id) => {
              const index = atlas.tree?.byNote.get(id)
              if (index !== undefined) navigate(noteUrl(atlas.tree!.items[index].path))
            }}
            label={t('graph.canvas')}
            glow={me?.appearance?.graph_glow !== false}
            notesLabel={(count) => t('graph.notes', { count })}
          />
        )}

        {/* On top: the chooser, the clouds and the search. */}
        <div ref={head} className="pointer-events-none absolute inset-x-0 top-0 z-20 flex flex-col gap-2 px-3 pt-3" data-testid="atlas-head">
          <div className="flex items-center gap-2">
            {/* Wide: every space as a chip. */}
            <div ref={chips} className="pointer-events-auto hidden min-w-0 flex-1 gap-2 overflow-x-auto py-0.5 [scrollbar-width:none] sm:flex" role="group" aria-label={t('graph.atlas.chooser')}>
              {withNotes.map((name) => {
                const active = name === space
                const look = spaceLook(name)
                return (
                  <button
                    key={name}
                    type="button"
                    onClick={() => choose(name)}
                    aria-pressed={active}
                    className="flex shrink-0 items-center gap-2 rounded-full border border-ink-700 bg-ink-900 px-3 py-1.5 text-sm"
                    style={active ? { borderColor: look.color, background: `color-mix(in srgb, ${look.color} 18%, var(--color-ink-900))` } : undefined}
                    data-testid="atlas-chip"
                    data-space={name}
                  >
                    {spaceMark(name)}
                    <span className="font-semibold text-mist-100">{name}</span>
                    <span className="text-xs font-medium text-mist-300 tabular-nums">{counts?.[name]}</span>
                  </button>
                )
              })}
            </div>
            {/* Narrow: the chosen space opens the list. */}
            {!searching && space && (
              <div className="pointer-events-auto relative sm:hidden">
                <button
                  type="button"
                  onClick={() => setMenu((open) => !open)}
                  aria-haspopup="menu"
                  aria-expanded={menu}
                  aria-label={t('graph.atlas.chooseSpace')}
                  className={'flex max-w-[60vw] items-center gap-2 rounded-full px-3.5 py-2 text-sm ' + GLASS}
                  style={{ borderColor: spaceLook(space).color }}
                  data-testid="atlas-menu"
                >
                  {spaceMark(space)}
                  <span className="truncate font-semibold text-mist-100">{space}</span>
                  <span className="text-xs text-mist-300 tabular-nums">{counts?.[space]}</span>
                  <Symbol name="chevronDown" className="h-3.5 w-3.5 text-mist-500" />
                </button>
                {menu && (
                  <div className="absolute top-full left-0 z-30 mt-2 w-64 rounded-2xl border border-ink-700 bg-ink-900 p-1.5 shadow-2xl" role="menu">
                    {withNotes.map((name) => (
                      <button key={name} type="button" role="menuitemradio" aria-checked={name === space} onClick={() => choose(name)} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-ink-800">
                        {spaceMark(name)}
                        <span className="flex-1 truncate text-mist-100">{name}</span>
                        <span className="text-xs text-mist-400 tabular-nums">{counts?.[name]}</span>
                        {name === space && <Symbol name="check" className="h-4 w-4 text-accent-400" />}
                      </button>
                    ))}
                    <div className="mt-1.5 border-t border-ink-700 px-1 pt-2 pb-1">{cloudSwitch}</div>
                  </div>
                )}
              </div>
            )}
            {!searching && <div className="flex-1 sm:hidden" />}
            <div className="pointer-events-auto hidden md:block">{cloudSwitch}</div>
            <div className="pointer-events-auto hidden w-60 shrink-0 sm:block">{searchBox}</div>
            {searching ? (
              <div className="pointer-events-auto flex flex-1 items-center gap-2 sm:hidden">
                <div className="min-w-0 flex-1">{searchBox}</div>
                <button type="button" onClick={closeSearch} className="text-sm font-semibold text-accent-400">
                  {t('graph.atlas.cancel')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setSearching(true)
                  window.setTimeout(() => searchField.current?.focus(), 0)
                }}
                aria-label={t('graph.atlas.search')}
                className={'pointer-events-auto rounded-full p-2.5 text-mist-200 sm:hidden ' + GLASS}
              >
                <Symbol name="search" className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="pointer-events-auto hidden sm:block md:hidden">{cloudSwitch}</div>
          {found && (
            <div className="pointer-events-auto ml-auto w-full max-w-[26rem] overflow-hidden rounded-2xl border border-ink-700 bg-ink-900 shadow-2xl" data-testid="atlas-results">
              {found.length === 0 && <p className="p-3.5 text-sm text-mist-500">{t('graph.atlas.nothingFound')}</p>}
              {found.map((hit) => (
                <button
                  key={hit.path}
                  type="button"
                  onClick={() => {
                    show(hit.path, hit.title)
                    closeSearch()
                  }}
                  className="flex w-full items-center gap-2.5 border-t border-ink-800 px-3 py-2 text-left first:border-t-0 hover:bg-ink-800"
                >
                  <span className="flex w-5 justify-center" style={{ color: folderColor(hit.path) }}>
                    <Symbol name="folder" className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-mist-100">{hit.title}</span>
                    <span className="block truncate text-xs text-mist-500">{folderOf(hit.path).replace(/\//g, ' › ')}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Bottom left: the islands of the space and where it leads. */}
        {shown && (islands.length > 0 || elsewhere.length > 0 || cloud === 'topics') && (
          <div ref={legend} className="absolute bottom-4 left-3 hidden w-64 rounded-2xl border border-ink-700 bg-ink-900 pb-1.5 text-sm md:block" data-testid="atlas-legend">
            {islands.length > 0 && (
              <>
                <div className="px-3 pt-2.5 pb-1 text-xs font-semibold text-mist-500">{t(`graph.atlas.legend.${cloud}`)}</div>
                <ul className="max-h-64 overflow-y-auto">
                  {islands.map((island) => (
                    <li key={island.index}>
                      <button type="button" onClick={() => view.current?.flyToItem(island.index)} className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left hover:bg-ink-800" data-testid="atlas-island">
                        <span className="flex w-5 shrink-0 justify-center" style={{ color: island.color }}>
                          <LookIcon name={island.icon} fallback={ownMark(island.icon)} className="h-4 w-4" />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-mist-100">{island.name}</span>
                        <span className="text-xs font-medium text-mist-300 tabular-nums">{island.count}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {elsewhere.length > 0 && (
              <>
                <div className="mx-3 mt-1 border-t border-ink-700" />
                <div className="px-3 pt-2 pb-1 text-xs font-semibold text-mist-500">{t('graph.atlas.connected')}</div>
                {elsewhere.slice(0, 4).map((other) => (
                  <button key={other.space} type="button" onClick={() => choose(other.space)} className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left hover:bg-ink-800" data-testid="atlas-elsewhere">
                    <span className="flex w-5 shrink-0 justify-center">{spaceMark(other.space)}</span>
                    <span className="min-w-0 flex-1 truncate text-mist-100">{other.space}</span>
                    <span className="text-xs text-mist-300 tabular-nums">{t('graph.links', { count: other.links })}</span>
                  </button>
                ))}
              </>
            )}
            {cloud === 'topics' && (
              <div className="mx-3 mt-1 border-t border-ink-700 pt-2 text-xs text-mist-500">
                {shown.status === 'building' || shown.working ? (
                  <div role="status">{t('graph.topicsWorking')}</div>
                ) : (
                  shown.built && <div>{t('graph.topicsBuilt', { when: formatDate(shown.built) })}</div>
                )}
                <div className="mt-0.5">{t('graph.topicsFrom')}</div>
                {shown.manage && (
                  <button
                    type="button"
                    onClick={() => void graphApi.topics(shown.space).then(() => setReload((value) => value + 1), () => undefined)}
                    disabled={shown.status === 'building' || shown.working}
                    className="mt-2 mb-1 inline-flex items-center gap-1.5 rounded-full border border-ink-700 px-3 py-1 text-mist-300 hover:bg-ink-800 disabled:opacity-50"
                  >
                    <Symbol name="refresh" className="h-3.5 w-3.5" /> {t('graph.topicsAgain')}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Bottom right: zoom and the whole space, above the spider of Lore when it sits in the corner. */}
        {shown && (
          <div className={'absolute right-3 bottom-[calc(1rem+var(--lore-corner,0px))] flex flex-col overflow-hidden rounded-xl ' + GLASS}>
            <button type="button" onClick={() => view.current?.zoomBy(1.5)} className="p-2.5 text-mist-300 hover:bg-ink-800 hover:text-mist-100" title={t('graph.zoomIn')} aria-label={t('graph.zoomIn')}>
              <Symbol name="plus" />
            </button>
            <button type="button" onClick={() => view.current?.zoomBy(1 / 1.5)} className="border-t border-ink-700 p-2.5 text-mist-300 hover:bg-ink-800 hover:text-mist-100" title={t('graph.zoomOut')} aria-label={t('graph.zoomOut')}>
              <Symbol name="minus" />
            </button>
            <button
              type="button"
              onClick={() => {
                setChosen(null)
                view.current?.fit()
              }}
              className="border-t border-ink-700 p-2.5 text-mist-300 hover:bg-ink-800 hover:text-mist-100"
              title={t('graph.atlas.fit') + ' (0)'}
              aria-label={t('graph.atlas.fit')}
              data-testid="atlas-fit"
            >
              <Symbol name="fit" />
            </button>
          </div>
        )}

        {/* The chosen note. */}
        {chosen && (
          <div className="absolute right-3 bottom-[calc(10rem+var(--lore-corner,0px))] left-3 rounded-2xl border border-ink-700 bg-ink-900/95 p-4 shadow-2xl backdrop-blur sm:right-16 sm:left-auto sm:w-[24rem] md:top-20 md:bottom-auto" data-testid="graph-card">
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs text-mist-500">{folderOf(chosen.path).replace(/\//g, ' › ')}</div>
                <h2 className="mt-0.5 truncate text-lg font-semibold">{chosen.title}</h2>
              </div>
              <button type="button" onClick={() => setChosen(null)} className="rounded-md p-1 text-mist-500 hover:bg-ink-800 hover:text-mist-100" aria-label={t('common.close')}>
                <Symbol name="close" />
              </button>
            </div>
            {links && (
              <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                <span className="rounded-full bg-ink-800 px-2 py-0.5 text-mist-400">{t('graph.links', { count: links.outgoing.filter((link) => link.path).length })}</span>
                <span className="rounded-full bg-ink-800 px-2 py-0.5 text-mist-400">{t('graph.backlinks', { count: links.backlinks.length })}</span>
              </div>
            )}
            {links && links.backlinks.length > 0 && (
              <ul className="mt-3 space-y-1 text-sm">
                {links.backlinks.slice(0, 3).map((back) => (
                  <li key={back.path + back.line} className="truncate text-mist-400">
                    <button type="button" onClick={() => show(back.path, back.title)} className="font-medium text-mist-200 hover:text-accent-400">
                      {back.title}
                    </button>
                    <span className="text-mist-600"> · {folderOf(back.path).replace(/\//g, ' › ')}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={() => navigate(noteUrl(chosen.path))} className="inline-flex items-center gap-2 rounded-full bg-accent-500 px-4 py-1.5 text-sm font-semibold text-on-accent hover:bg-accent-400">
                <Symbol name="open" /> {t('graph.open')}
              </button>
              <button type="button" onClick={() => view.current?.flyToNote(chosen.id)} className="rounded-full border border-ink-700 px-3.5 py-1.5 text-sm text-mist-300 hover:bg-ink-800">
                {t('graph.flyToNote')}
              </button>
            </div>
          </div>
        )}

        {space && !shown && !failed && (
          <div className="absolute inset-0 flex items-center justify-center" role="status">
            <p className={'rounded-full px-4 py-1.5 text-sm text-mist-300 ' + GLASS}>{t('graph.atlas.loading')}</p>
          </div>
        )}
        {failed && (
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <div className={'flex flex-col items-center gap-3 rounded-2xl px-5 py-4 text-sm text-mist-300 ' + GLASS}>
              <p>{t('graph.atlas.failed')}</p>
              <button type="button" onClick={() => setReload((value) => value + 1)} className="rounded-full border border-ink-700 px-3.5 py-1 hover:bg-ink-800">
                {t('graph.atlas.retry')}
              </button>
            </div>
          </div>
        )}

        {status === 'ready' && counts && total === 0 && (
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <div className="flex max-w-md flex-col items-center gap-3 rounded-2xl border border-ink-700 bg-ink-900/90 px-5 py-4 text-center text-sm text-mist-400" data-testid="graph-empty">
              {scan.running ? (
                <p>{t('scan.graphEmpty')}</p>
              ) : (
                <>
                  {/* The first step said, with a button for it (P1.18): a space first, then a note. */}
                  <p>{spaces.length === 0 ? t('graph.empty') : t('graph.emptyMember')}</p>
                  {spaces.length === 0 ? (
                    <button type="button" onClick={() => askVaultAction({ kind: 'new-space' })} className={FIRST_STEP}>
                      <Symbol name="plus" /> {t('sidebar.newSpace')}
                    </button>
                  ) : (
                    home && (
                      <button type="button" onClick={() => askNewNote(home.name)} className={FIRST_STEP}>
                        <Symbol name="plus" /> {t('sidebar.newNote')}
                      </button>
                    )
                  )}
                  {me?.role === 'operator' && spaces.length === 0 && <p className="text-xs text-mist-500">{t('graph.importHint')}</p>}
                </>
              )}
            </div>
          </div>
        )}

        {/* First hint, with the keys. */}
        {hintOpen && !chosen && shown && (
          <div className="absolute bottom-4 left-1/2 hidden max-w-[calc(100%-38rem)] -translate-x-1/2 items-center gap-3 rounded-full border border-ink-700 bg-ink-900/90 py-1.5 pr-1.5 pl-4 text-xs text-mist-400 backdrop-blur xl:flex" title={t('graph.atlas.keys')}>
            <span className="truncate">{t('graph.atlas.hint')}</span>
            <button type="button" onClick={() => setHintOpen(false)} className="rounded-full p-1 hover:bg-ink-800 hover:text-mist-100" aria-label={t('graph.closeHint')}>
              <Symbol name="close" className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        <p className="sr-only">{t('graph.atlas.keys')}</p>
      </main>
    </>
  )
}
