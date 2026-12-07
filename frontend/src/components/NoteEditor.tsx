/**
 * The editor of a note: the properties (front matter) on top, the text below in Milkdown Crepe with the Obsidian
 * layer, and a plain Markdown view for those who want it (the switch in the toolbar, or the default of the account).
 * The Markdown view stands on the page like the visual editor, without a frame, growing with the text, and keeps the
 * whole toolbar: its commands write the signs into the text, so that the browser's undo takes them back.
 *
 * The page asks for the text to save with `text()`: the head (untouched unless a property changed) plus the body
 * through the block layer, so only what was changed differs from the file. The editor itself only says that
 * something changed (`onChange`), serializing nothing while typing.
 *
 * When the editor goes away (another note, back to reading), it hands its last text to `onLeave` first: layout
 * effects are cleaned up before the page's own effects, so the page's last save has the words typed just before.
 */
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { Selection, TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { useTranslation } from 'react-i18next'

import '@milkdown/crepe/theme/common/style.css'
import '../styles/editor.css'

import { ApiError, everydayApi, fileUrl, inkApi, linkTitleApi, uploadFile, vaultApi, type Uploaded } from '../api/client'
import { immichConnected, onImmichChange } from '../immich/api'
import { useImmichPicker } from '../immich/usePicker'
import { askToDraw } from '../lib/ink'
import { clockTime, today as isoToday } from '../lib/everyday'
import { TemplatePicker } from './TemplatePicker'
import { createEditor, type AiScope, type EditorCommand, type FileHelpers, type NoteEditor as Engine } from '../editor/editor'
import { editorLabels } from '../editor/labels'
import { errorText } from '../lib/errors'
import { allFolds } from '../editor/folds'
import { FOLD_ALL_EVENT, FOLDS_EVENT, readFolds, setFolds, toggleFold } from '../lib/folds'
import { splitNote } from '../editor/frontmatter'
import type { LinkHelpers } from '../editor/live'
import { fileKind, isFileTarget, isPasted, relativeTarget } from '../lib/files'
import type { LinkIndex } from '../lib/links'
import { aiMenu, type AiAsk } from '../lib/aiMenu'
import { useContextMenu, type MenuItem } from '../lib/menu'
import { linesShown, rememberLines, rememberToolbar, toolbarHidden } from '../lib/toolbar'
import { baseName, folderOf } from '../lib/vault'
import { dayName } from '../lib/dayname'
import { useStore } from '../state/store'
import { NameDialog } from './NameDialog'
import { useCommands, type Command } from '../lib/commands'
import { useAuth } from '../state/auth'
import { CONTEXT, type Anchor } from '../lib/comments'
import { usePeek } from '../lib/commentPeek'
import type { Thread } from '../api/client'
import { CommentPeek } from './CommentPeek'
import { ImageViewer } from './ImageViewer'
import { picturesIn, type Picture } from '../lib/pictures'
import { AiDialog } from './AiDialog'
import { EditorToolbar, ShowToolbar, type ToolbarTarget } from './EditorToolbar'
import { sourceEdit, sourceStatus, type SourceEdit } from '../lib/sourceTools'
import { FindBar } from './FindBar'
import { Properties } from './Properties'
import { PdfWidgets } from '../editor/pdfWidgets'
import { InkWidgets } from './InkEmbeds'
import { DesignDialog } from '../designs/DesignDialog'
import { DesignWidgets } from '../designs/DesignEmbeds'
import { insertDesign, type PlacedDesign } from '../designs/line'

export type EditorMode = 'visual' | 'source'

export type EditorHandle = {
  /** The whole note as it would be saved now. */
  text: () => string
  /** The note changed on disk and nothing was typed here: show the new text. */
  replace: (content: string) => void
  /** Scroll to a comment thread's words in the text and let them blink; false when they are not there. */
  revealComment: (id: number) => boolean
}

type Props = {
  path: string
  /** The note as it is on disk. Read once; later changes come through `replace`. */
  content: string
  /** Where the note's wiki links lead, asked from the server (made and seeded by the page). */
  links: LinkIndex
  mode: EditorMode
  readOnly?: boolean
  onChange: () => void
  onLeave: (text: string) => void
  onOpenLink: (target: string, newTab: boolean) => void
  /** The toolbar's switch between the visual editor and the Markdown view. */
  onMode?: (mode: EditorMode) => void
  /** A line for the page's notice (an AI result taken over, a note made from it). */
  onNotice?: (text: string) => void
  onFileRefused?: () => void
  /** Files were uploaded (what came out of them is in each). */
  onUploaded?: (done: Uploaded[]) => void
  /** An upload was refused; the server's code says why. */
  onUploadFailed?: (code: string) => void
  /** Words chosen in the text get a comment (the page opens the column with a new thread). */
  onComment?: (anchor: Anchor) => void
  /** The note's comment threads: the open ones are marked in the text, with their preview on the mouse. */
  threads?: Thread[] | null
  onShowThread?: (id: number) => void
}

/**
 * Where the caret stands when editing starts: at the end of the note when all of it is in view, else at the end of
 * the first block in view. At the very start it changed the title with the first key (review before 1.0.0, P3.18).
 */
function startCaret(view: EditorView): void {
  const { doc } = view.state
  const box = view.dom.getBoundingClientRect()
  let at = Selection.atEnd(doc)
  if (box.bottom > window.innerHeight) {
    const found = view.posAtCoords({ left: box.left + 24, top: Math.max(box.top, 0) + 8 })
    if (found) {
      const $pos = doc.resolve(found.pos)
      at = $pos.depth > 0 ? Selection.near(doc.resolve($pos.end(1)), -1) : Selection.near($pos)
    }
  }
  view.dispatch(view.state.tr.setSelection(at))
}

export const NoteEditor = forwardRef<EditorHandle, Props>(function NoteEditor(
  { path, content, links, mode, readOnly = false, onChange, onLeave, onOpenLink, onMode, onNotice, onFileRefused, onUploaded, onUploadFailed, onComment, threads, onShowThread },
  ref,
) {
  const { spaces } = useStore()
  const dayPattern = useRef<string | undefined>(undefined)
  dayPattern.current = spaces.find((space) => space.name === path.split('/')[0])?.daily_format
  const { t } = useTranslation()
  const host = useRef<HTMLDivElement>(null)
  const engine = useRef<Engine | null>(null)
  // The same editor for the toolbar, which draws again when it comes.
  const [ready, setReady] = useState<Engine | null>(null)
  const [toolbarOff, setToolbarOff] = useState(toolbarHidden)
  const [lines, setLines] = useState(linesShown)
  // AI in the editor: only when the operator allows it and the account switched its own service on.
  const { me } = useAuth()
  // Titles of pasted links, when the operator allows asking the pages (read when a link is pasted).
  const titles = useRef(false)
  // The words chosen into a note of their own beside this one (Obsidian's note composer), a link in their place.
  const [extracting, setExtracting] = useState<{ scope: AiScope; name: string } | null>(null)
  const startExtract = () => {
    const engineNow = engine.current
    const scope = engineNow?.aiScope()
    if (!scope || scope.whole) return onNotice?.(t('extract.chooseFirst'))
    // The first line of what was chosen, without its Markdown, as a name to start from.
    const first = scope.markdown.split(/\r?\n/).find((line) => line.trim()) ?? ''
    const name = first.replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[.\]\s+)?|\d+[.)]\s+|>\s*)/, '').replace(/[*_`~=[\]#^|\\/:?<>"]/g, '').trim().slice(0, 60)
    setExtracting({ scope, name })
  }
  const extract = async (name: string) => {
    const chosen = extracting
    const engineNow = engine.current
    if (!chosen || !engineNow) return
    setExtracting(null)
    try {
      const made = await vaultApi.create(folderOf(path), name, chosen.scope.markdown.trim() + '\n')
      engineNow.replaceMarkdown(`[[${baseName(made.path).replace(/\.md$/i, '')}]]`, chosen.scope)
      onNotice?.(t('extract.done', { name: baseName(made.path).replace(/\.md$/i, '') }))
    } catch (error) {
      onNotice?.(errorText(error instanceof ApiError ? error.code : 'internal_error'))
    }
  }

  // "Fold all" and "unfold all" from the palette, while writing: this editor names the folds its note has.
  useEffect(() => {
    const all = (event: Event) => {
      const { path: asked, fold } = (event as CustomEvent<{ path: string; fold: boolean }>).detail
      const view = engine.current?.view
      if (asked !== path || !view) return
      setFolds(path, fold ? allFolds(view.state) : [])
    }
    window.addEventListener(FOLD_ALL_EVENT, all)
    return () => window.removeEventListener(FOLD_ALL_EVENT, all)
  }, [path])
  useEffect(() => {
    titles.current = !!me?.link_titles
  }, [me?.link_titles])
  const aiReady = !!me?.ai_ready && !readOnly
  const [aiAsk, setAiAsk] = useState<AiAsk | null>(null)
  // Files that wiki links name, as the server resolves them: vault path, or null when there is none.
  const fileTargets = useRef(new Map<string, string | null>())
  // The note as last shown or typed: head and body kept apart; `body` is only current while no editor runs.
  const initial = useMemo(() => splitNote(content), [content])
  const [head, setHead] = useState(initial.head)
  const headRef = useRef(initial.head)
  const body = useRef(initial.body)
  const [source, setSource] = useState('')
  const sourceRef = useRef('')
  // The Markdown view's field, and who listens for its caret (the toolbar).
  const sourceField = useRef<HTMLTextAreaElement>(null)
  const sourceListeners = useRef(new Set<() => void>())
  const sourceMoved = () => sourceListeners.current.forEach((listener) => listener())
  const [problem, setProblem] = useState<string | null>(null)
  const menu = useContextMenu()
  // Find and replace: open or not, the row for replacing, and each ask to focus a field (Ctrl+F, Ctrl+H).
  const [finding, setFinding] = useState<{ field: 'find' | 'replace'; seed: string | null; ask: number } | null>(null)
  const [replacing, setReplacing] = useState(false)

  const latest = useRef({ onChange, onLeave, onOpenLink, onFileRefused, onUploaded, onUploadFailed, comment: () => undefined as void })
  latest.current = { onChange, onLeave, onOpenLink, onFileRefused, onUploaded, onUploadFailed, comment: () => comment() }
  // "Aus Immich" (the shared module immich): the dialog, and whether it may be offered (the account connected Immich).
  const immich = useImmichPicker((code) => latest.current.onUploadFailed?.(code))
  const immichRef = useRef(immich)
  immichRef.current = immich
  /** Files from Immich for this note, taken by the server like uploads: for each what to link, as `upload` gives. */
  const pickFromImmich = async (): Promise<Uploaded[]> => {
    const done = (await immichRef.current.pick({ note: path })).filter((item): item is Uploaded => item !== null)
    if (done.length) latest.current.onUploaded?.(done)
    return done
  }
  /**
   * A new drawing for this note, made by the server in its attachment folder (named like a pasted picture): its embed
   * text, and its block opens for drawing as soon as it shows (`open`; the Markdown view shows no block). Null when
   * none was made (the page says why).
   */
  const makeDrawing = async (open = true): Promise<string | null> => {
    try {
      const made = await inkApi.create(path)
      if (open) askToDraw(made.path)
      return made.embed
    } catch (error) {
      latest.current.onUploadFailed?.(error instanceof ApiError ? error.code : 'internal_error')
      return null
    }
  }
  // "Einfügen › Design" (module verbinden 0.5.0): the dialog, and where a design's new picture lies before the editor asks.
  const [designing, setDesigning] = useState(false)
  const knowDesignPicture = (made: PlacedDesign) => {
    const key = made.embed.replace(/^!\[\[|\]\]$/g, '').split('#')[0].split('|')[0].trim()
    fileTargets.current.set(key, made.path)
  }
  const placeDesign = (made: PlacedDesign) => {
    const now = engine.current
    if (!now || now.view.isDestroyed) return
    knowDesignPicture(made)
    insertDesign(now.view, made)
    now.view.focus()
    now.refresh()
  }
  const linksRef = useRef(links)
  linksRef.current = links
  useEffect(() => {
    links.listen(() => engine.current?.refresh())
    engine.current?.refresh()
  }, [links])

  const modeRef = useRef(mode)
  modeRef.current = mode
  const current = (): string => {
    if (modeRef.current === 'source') return sourceRef.current
    return headRef.current + (engine.current ? engine.current.text() : body.current)
  }

  useImperativeHandle(ref, () => ({
    text: current,
    revealComment: (id: number) => engine.current?.comments.reveal(id) ?? false,
    replace: (next: string) => {
      const split = splitNote(next)
      headRef.current = split.head
      setHead(split.head)
      body.current = split.body
      if (modeRef.current === 'source') {
        sourceRef.current = next
        setSource(next)
      } else engine.current?.replace(split.body)
    },
  }))

  // The visual editor: made when the mode is visual, its text kept when it goes.
  useEffect(() => {
    if (mode !== 'visual' || !host.current) return
    const root = document.createElement('div')
    host.current.appendChild(root)
    let alive = true
    let made: Engine | null = null
    const labels = editorLabels(t)
    // "@tomorrow" links to the daily note as this note's space names it (P5.22).
    labels.dates.dayName = (iso) => dayName(dayPattern.current, iso)
    // A file target the server has not been asked about yet: asked once, and the links are drawn again with the answer.
    const lookup = (target: string): string | null | undefined => {
      const key = target.split('#')[0].split('|')[0].trim()
      if (fileTargets.current.has(key)) return fileTargets.current.get(key)
      fileTargets.current.set(key, undefined as never)
      vaultApi
        .resolve(path, key, 'embed')
        .then((found) => found.path, () => null)
        .then((found) => {
          fileTargets.current.set(key, found)
          if (alive) engine.current?.refresh()
        })
      return undefined
    }
    // A note of that name wins: `[[Report.pdf]]` is the note when there is one called so.
    const asFile = (target: string) => isFileTarget(target) && !linksRef.current.resolve(target)
    const helpers: LinkHelpers = {
      exists: (target) => (asFile(target) ? lookup(target) !== null : linksRef.current.exists(target)),
      open: (target, newTab) => latest.current.onOpenLink(target, newTab),
      embed: (target) => {
        if (!asFile(target)) return null
        const found = lookup(target)
        if (found === null || found === undefined) return found
        const kind = fileKind(found)
        if (kind === 'pdf') return { url: found, kind }
        // An SVG may be a drawing: the page asks the server and shows its block, or the link again.
        if (kind === 'svg') return { url: found, kind: 'ink' }
        return kind === 'image' || kind === 'video' || kind === 'audio' ? { url: fileUrl(found), kind } : null
      },
    }
    const files: FileHelpers = {
      src: (written) => {
        const target = relativeTarget(path, written)
        return target ? fileUrl(target) : written
      },
      upload: async (chosen) => {
        const results = await Promise.all(
          chosen.map((file) =>
            uploadFile(file, { note: path, pasted: isPasted(file) }).catch((error: unknown) => {
              latest.current.onUploadFailed?.(error instanceof ApiError ? error.code : 'internal_error')
              return null
            }),
          ),
        )
        const done = results.filter((item): item is Uploaded => item !== null)
        if (done.length) {
          // A link typed before its file was there was looked up as missing: asked again now.
          for (const [key, found] of fileTargets.current) if (found === null) fileTargets.current.delete(key)
          engine.current?.refresh()
          latest.current.onUploaded?.(done)
        }
        return results.map((item) => item && { link: item.link, name: baseName(item.path), image: fileKind(item.path) === 'image' })
      },
      immich: {
        offered: () => immichConnected(),
        subscribe: onImmichChange,
        pick: async () => {
          const done = await pickFromImmich()
          if (done.length) {
            for (const [key, found] of fileTargets.current) if (found === null) fileTargets.current.delete(key)
            engine.current?.refresh()
          }
          return done.map((item) => ({ link: item.link, name: baseName(item.path), image: fileKind(item.path) === 'image' }))
        },
      },
    }
    const started = body.current
    createEditor({
      drawing: readOnly ? undefined : () => makeDrawing(),
      design: readOnly ? undefined : () => setDesigning(true),
      root,
      original: started,
      readOnly,
      labels,
      links: () => helpers,
      search: () => (query) => linksRef.current.search(query),
      onChange: () => latest.current.onChange(),
      files: readOnly ? undefined : files,
      onFileRefused: () => latest.current.onFileRefused?.(),
      comment: onComment && !readOnly ? { label: t('comments.here'), run: () => latest.current.comment() } : undefined,
      linkTitle: (url) => (titles.current ? linkTitleApi.title(url).then((found) => found.title, () => null) : null),
      folds: {
        keys: () => readFolds(path),
        toggle: (key) => toggleFold(path, key),
        set: (keys) => setFolds(path, keys),
        subscribe: (changed) => {
          const heard = (event: Event) => (event as CustomEvent<string>).detail === path && changed()
          window.addEventListener(FOLDS_EVENT, heard)
          return () => window.removeEventListener(FOLDS_EVENT, heard)
        },
        label: (folded, name) => t(folded ? 'folds.unfold' : 'folds.fold', { name: name.trim().slice(0, 60) }),
      },
    })
      .then((editor) => {
        if (!alive) return void editor.destroy()
        made = editor
        engine.current = editor
        setReady(editor)
        // The note was loaded again while the editor was starting.
        if (body.current !== started) editor.replace(body.current)
        if (!readOnly) {
          startCaret(editor.view)
          editor.view.focus()
        }
      })
      .catch(() => setProblem('editor_failed'))
    return () => {
      alive = false
      setReady(null)
      if (made) {
        body.current = made.text()
        if (engine.current === made) engine.current = null
        const gone = made
        void gone.destroy().finally(() => root.remove())
      } else root.remove()
    }
    // Made once per mode; the page gives the editor a new key for another note.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, readOnly])

  // The Markdown view's commands: on the field's text, written so that undo takes them back.
  const sourceTarget = useMemo<ToolbarTarget>(
    () => ({
      run: (command, option) => {
        const field = sourceField.current
        if (!field || readOnly) return
        field.focus()
        if (command === 'undo' || command === 'redo') {
          document.execCommand(command)
          return sourceMoved()
        }
        if (command === 'attachment') return void attachInSource(field)
        if (command === 'immich') return void immichInSource(field)
        if (command === 'drawing') return void drawInSource(field)
        const change = sourceEdit(command, field.value, field.selectionStart, field.selectionEnd, option)
        if (change) writeSource(field, change)
        sourceMoved()
      },
      status: () => {
        const field = sourceField.current
        return sourceStatus(field?.value ?? '', field?.selectionStart ?? 0, field?.selectionEnd ?? 0)
      },
      subscribe: (listener) => {
        sourceListeners.current.add(listener)
        return () => void sourceListeners.current.delete(listener)
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the upload reads the path when it runs
    [readOnly],
  )
  /** A new drawing in the Markdown view: its embed on a line of its own at the caret. */
  const drawInSource = async (field: HTMLTextAreaElement) => {
    const embed = await makeDrawing(false)
    if (!embed) return
    field.focus()
    const at = field.selectionEnd
    const before = field.value.slice(0, at)
    const words = (before && !before.endsWith('\n') ? '\n' : '') + embed + '\n'
    writeSource(field, { from: at, to: at, insert: words, select: [at + words.length, at + words.length] })
  }
  /** Files chosen in the Markdown view: uploaded for this note, their links at the caret. */
  /** Files from Immich in the Markdown view: taken for this note, their links at the caret, as for files chosen. */
  const immichInSource = async (field: HTMLTextAreaElement) => {
    const done = await pickFromImmich()
    if (!done.length) return
    const words = done.map((item) => (fileKind(item.path) === 'image' ? `![](${item.link})` : `[${baseName(item.path)}](${item.link})`)).join(' ')
    field.focus()
    const at = field.selectionEnd
    writeSource(field, { from: at, to: at, insert: words, select: [at + words.length, at + words.length] })
  }
  const attachInSource = async (field: HTMLTextAreaElement) => {
    const chosen = await new Promise<File[]>((resolve) => {
      const input = document.createElement('input')
      input.type = 'file'
      input.multiple = true
      input.addEventListener('change', () => resolve([...(input.files ?? [])]))
      input.addEventListener('cancel', () => resolve([]))
      input.click()
    })
    if (!chosen.length) return
    const done = (
      await Promise.all(
        chosen.map((file) =>
          uploadFile(file, { note: path, pasted: false }).catch((error: unknown) => {
            latest.current.onUploadFailed?.(error instanceof ApiError ? error.code : 'internal_error')
            return null
          }),
        ),
      )
    ).filter((item): item is Uploaded => item !== null)
    if (!done.length) return
    latest.current.onUploaded?.(done)
    const words = done.map((item) => (fileKind(item.path) === 'image' ? `![](${item.link})` : `[${baseName(item.path)}](${item.link})`)).join(' ')
    field.focus()
    const at = field.selectionEnd
    writeSource(field, { from: at, to: at, insert: words, select: [at + words.length, at + words.length] })
  }
  useEffect(() => {
    if (mode !== 'source') return
    const moved = () => document.activeElement === sourceField.current && sourceMoved()
    document.addEventListener('selectionchange', moved)
    return () => document.removeEventListener('selectionchange', moved)
  }, [mode])
  // The field grows with the text: the page scrolls, as with the visual editor.
  useLayoutEffect(() => {
    const field = sourceField.current
    if (mode !== 'source' || !field) return
    const fit = () => {
      field.style.height = '0px'
      field.style.height = field.scrollHeight + 'px'
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [mode, source, lines])

  // Switching to the Markdown view: the whole note as text.
  useEffect(() => {
    if (mode !== 'source') return
    const text = headRef.current + body.current
    sourceRef.current = text
    setSource(text)
    return () => {
      const split = splitNote(sourceRef.current)
      headRef.current = split.head
      setHead(split.head)
      body.current = split.body
    }
  }, [mode])

  // Before the page's effects run their clean-up: the last text goes to the page.
  useLayoutEffect(() => {
    return () => latest.current.onLeave(current())
  }, [])

  /**
   * The words chosen in the text as the anchor of a comment: they and a little around them, as plain text, the way
   * the reading view shows them (where the thread's words are found and lit again).
   */
  const commentAnchor = (): Anchor | null => {
    const now = engine.current
    if (!now) return null
    const { doc, selection } = now.view.state
    const { from, to, empty } = selection
    if (empty) return null
    const chosen = doc.textBetween(from, to, '\n')
    const quote = chosen.trim()
    if (!quote) return null
    const lead = chosen.length - chosen.trimStart().length
    const tail = chosen.length - chosen.trimEnd().length
    return {
      quote,
      before: (doc.textBetween(Math.max(0, from - CONTEXT * 2), from, '\n') + chosen.slice(0, lead)).slice(-CONTEXT),
      after: (chosen.slice(chosen.length - tail) + doc.textBetween(to, Math.min(doc.content.size, to + CONTEXT * 2), '\n')).slice(0, CONTEXT),
    }
  }
  const comment = () => {
    const anchor = commentAnchor()
    if (anchor) onComment?.(anchor)
  }

  // A picture opened over the page: a double click on it (one click chooses it for editing), or the menu.
  const [viewing, setViewing] = useState<{ pictures: Picture[]; start: number } | null>(null)
  /** The picture under a point of the screen, also beneath what the editor lays over it. */
  const pictureAt = (x: number, y: number): Element | null =>
    document.elementsFromPoint(x, y).find((element) => element.tagName === 'IMG' && !!host.current?.contains(element)) ?? null
  /** The note's pictures with the one under a point first, taken before a click changes what the editor shows. */
  const picturesAt = (x: number, y: number): { pictures: Picture[]; start: number } | null => {
    const root = host.current
    const image = pictureAt(x, y)
    if (!root || !image) return null
    const { pictures, elements } = picturesIn(root)
    const start = elements.indexOf(image as HTMLImageElement)
    return start < 0 ? null : { pictures, start }
  }
  // An embedded picture turns into its text when the caret comes to it: the second click of a double click lands on
  // that text. The picture is taken at the first press, and a double click soon after opens it.
  const pressed = useRef<{ found: { pictures: Picture[]; start: number }; at: number } | null>(null)

  // The open threads marked in the text; on a mark, the thread's preview (a tap on a touch screen as well).
  const peekState = usePeek()
  const { show: showPeek, hideSoon, hide: hidePeek } = peekState
  const threadsRef = useRef(threads)
  useEffect(() => {
    threadsRef.current = threads
    if (!ready) return
    ready.comments.set((threads ?? []).filter((thread) => !thread.resolved))
  }, [ready, threads])
  useEffect(() => {
    const root = host.current
    if (!ready || !root || !onShowThread) return
    const over = (event: Event) => {
      // Words being chosen: no preview over them.
      if (!ready.view.state.selection.empty && ready.view.hasFocus()) return hidePeek()
      const mark = (event.target as Element).closest?.('[data-comment-thread]')
      if (!mark) return hideSoon()
      const thread = threadsRef.current?.find((item) => String(item.id) === mark.getAttribute('data-comment-thread'))
      if (thread) showPeek(thread, mark.getBoundingClientRect(), mark)
    }
    root.addEventListener('mouseover', over)
    root.addEventListener('click', over)
    root.addEventListener('mouseleave', hideSoon)
    return () => {
      root.removeEventListener('mouseover', over)
      root.removeEventListener('click', over)
      root.removeEventListener('mouseleave', hideSoon)
    }
  }, [ready, onShowThread, showPeek, hideSoon, hidePeek])

  /** Ctrl+F and Ctrl+H: the bar opens, the words chosen in one line of the text in its field. */
  const askFind = (replace: boolean) => {
    const now = engine.current
    if (!now) return
    const { from, to, empty } = now.view.state.selection
    const chosen = empty ? '' : now.view.state.doc.textBetween(from, to, '\n')
    const seed = chosen && !chosen.includes('\n') ? chosen : null
    if (replace) setReplacing(true)
    setFinding((was) => ({ field: replace && (seed ?? was) ? 'replace' : 'find', seed, ask: (was?.ask ?? 0) + 1 }))
  }
  const findKeys = (event: KeyboardEvent) => {
    if (event.defaultPrevented || mode !== 'visual' || readOnly || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
    const key = event.key.toLowerCase()
    if (key !== 'f' && key !== 'h') return
    event.preventDefault()
    askFind(key === 'h')
  }
  // Closed with the editor: another mode, another note.
  useEffect(() => {
    if (!ready) setFinding(null)
  }, [ready])
  // F3 in the text while the bar is open.
  const stepKeys = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !finding || event.key !== 'F3' || !engine.current) return
    event.preventDefault()
    if (event.shiftKey) engine.current.find.previous()
    else engine.current.find.next()
  }

  /**
   * The editor's own menu for the right mouse button: clipboard, format, paragraph, insert; on a wiki link its note
   * first. A long press on a touch screen keeps the phone's own menu (selecting text needs it).
   */
  const openMenu = (event: MouseEvent) => {
    const engineNow = engine.current
    if (!engineNow || readOnly || (event.nativeEvent as PointerEvent).pointerType === 'touch') return
    event.preventDefault()
    // Before the caret moves: an embedded picture turns into its text then.
    const picture = picturesAt(event.clientX, event.clientY)
    // A click outside the selection puts the caret where it was: the menu works on what was clicked.
    const { view } = engineNow
    const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
    const { from, to } = view.state.selection
    if (at !== undefined && (at < from || at > to)) view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(at))))
    const run = (command: EditorCommand) => () => engineNow.run(command)
    const clip = (what: 'cut' | 'copy') => () => {
      engineNow.view.focus()
      document.execCommand(what)
    }
    const s = (key: string) => t(`editor.slash.${key}`)
    const target = (event.target as Element).closest('.nx-wiki[data-target]')?.getAttribute('data-target')
    // Reading the clipboard needs a secure page (https); on plain http the keyboard still pastes.
    const canPaste = window.isSecureContext && !!navigator.clipboard?.readText
    const commentable = !!onComment && !!commentAnchor()
    const extractable = !readOnly && !engineNow.aiScope().whole
    const items: MenuItem[] = [
      ...(picture ? ([{ label: t('viewer.open'), symbol: 'image', onSelect: () => setViewing(picture) }, 'separator'] satisfies MenuItem[]) : []),
      ...(commentable ? ([{ label: t('comments.here'), symbol: 'pencil', onSelect: comment }, 'separator'] satisfies MenuItem[]) : []),
      ...(extractable ? ([{ label: t('extract.menu'), symbol: 'note', onSelect: startExtract }, 'separator'] satisfies MenuItem[]) : []),
      ...(target
        ? ([
            { label: t('editorMenu.openLink'), symbol: 'note', onSelect: () => latest.current.onOpenLink(target, false) },
            { label: t('editorMenu.openLinkNewTab'), symbol: 'open', onSelect: () => latest.current.onOpenLink(target, true) },
            'separator',
          ] satisfies MenuItem[])
        : []),
      { label: t('editorMenu.cut'), symbol: 'cut', hint: t('editorMenu.keyCut'), onSelect: clip('cut') },
      { label: t('editorMenu.copy'), symbol: 'copy', hint: t('editorMenu.keyCopy'), onSelect: clip('copy') },
      {
        label: t('editorMenu.paste'),
        symbol: 'paste',
        hint: t('editorMenu.keyPaste'),
        disabled: !canPaste,
        onSelect: () => {
          void navigator.clipboard.readText().then((text) => {
            engineNow.view.focus()
            engineNow.view.dispatch(engineNow.view.state.tr.insertText(text).scrollIntoView())
          })
        },
      },
      'separator',
      {
        label: t('editorMenu.format'),
        items: [
          { label: t('editorMenu.bold'), hint: t('editorMenu.keyBold'), onSelect: run('bold') },
          { label: t('editorMenu.italic'), hint: t('editorMenu.keyItalic'), onSelect: run('italic') },
          { label: t('editorMenu.strike'), onSelect: run('strike') },
          { label: t('editorMenu.code'), onSelect: run('code') },
          { label: t('editorMenu.highlight'), onSelect: run('highlight') },
        ],
      },
      {
        label: t('editorMenu.paragraph'),
        items: [
          { label: s('text'), onSelect: run('text') },
          { label: s('h1'), onSelect: run('h1') },
          { label: s('h2'), onSelect: run('h2') },
          { label: s('h3'), onSelect: run('h3') },
          { label: s('quote'), onSelect: run('quote') },
          { label: s('bulletList'), onSelect: run('bulletList') },
          { label: s('orderedList'), onSelect: run('orderedList') },
          { label: s('taskList'), onSelect: run('taskList') },
          { label: s('code'), onSelect: run('codeBlock') },
        ],
      },
      ...(aiReady ? ([{ label: t('ai.menu'), symbol: 'sparkle', items: aiMenu(t, setAiAsk) }] satisfies MenuItem[]) : []),
      {
        label: t('editorMenu.insert'),
        items: [
          { label: s('wikiLink'), symbol: 'link', onSelect: run('wikiLink') },
          { label: s('callout'), onSelect: run('callout') },
          { label: s('table'), onSelect: run('table') },
          { label: s('divider'), onSelect: run('divider') },
          { label: s('attachment'), symbol: 'clip', onSelect: run('attachment') },
          ...(immich.connected ? [{ label: s('immich'), symbol: 'images' as const, onSelect: run('immich') }] : []),
          { label: s('drawing'), symbol: 'draw', onSelect: run('drawing') },
          { label: t('designs.insert'), symbol: 'palette', onSelect: () => setDesigning(true) },
        ],
      },
      'separator',
      { label: t('editorMenu.selectAll'), hint: t('editorMenu.keySelectAll'), onSelect: run('selectAll') },
    ]
    menu.open(event.clientX, event.clientY, items)
  }

  // The palette's formats and blocks, while the visual editor is open for writing.
  const [pickingTemplate, setPickingTemplate] = useState(false)
  // Plain text at the caret, over what is selected.
  const insertPlain = (text: string) => {
    const now = engine.current
    if (!now) return
    now.view.focus()
    now.view.dispatch(now.view.state.tr.insertText(text).scrollIntoView())
  }
  const insertTemplate = async (template: string) => {
    setPickingTemplate(false)
    const now = engine.current
    if (!now) return
    try {
      const { content: filled } = await everydayApi.preview(template, baseName(path).replace(/\.md$/i, ''))
      // Its front matter would land in the middle of the note: only the body goes in.
      now.view.focus()
      now.insertMarkdown(splitNote(filled).body)
    } catch (error) {
      onNotice?.(errorText(error instanceof ApiError ? error.code : 'internal_error'))
    }
  }

  useCommands((): Command[] => {
    // Offered from the first moment; a command asks for the editor only when it runs (it loads a little later).
    if (readOnly || mode !== 'visual') return []
    const group = t('palette.editor')
    const s = (key: string) => t(`editor.slash.${key}`)
    const run = (command: EditorCommand) => () => {
      const now = engine.current
      if (!now) return
      now.view.focus()
      now.run(command)
    }
    const entry = (command: EditorCommand, label: string, symbol?: Command['symbol'], keys?: string): Command => ({ id: 'editor.' + command, label, group, symbol, keys, run: run(command) })
    return [
      { id: 'editor.find', label: t('find.command'), group, symbol: 'search', keys: t('find.keyFind'), run: () => askFind(false) },
      { id: 'editor.extract', label: t('extract.menu'), group, symbol: 'note', run: startExtract },
      // Obsidian's core helpers: a template into the note already there, and the date or the time (P5.24).
      { id: 'editor.insertTemplate', label: t('insert.template'), group, symbol: 'template', run: () => setPickingTemplate(true) },
      { id: 'editor.insertDate', label: t('insert.date'), group, symbol: 'calendar', run: () => insertPlain(isoToday()) },
      { id: 'editor.insertTime', label: t('insert.time'), group, symbol: 'clock', run: () => insertPlain(clockTime()) },
      entry('moveUp', t('editor.moveUp'), 'chevronUp', 'Alt+↑'),
      // A table's own commands only with the caret in a table: elsewhere they did nothing and said nothing.
      ...(engine.current?.status().table
        ? [entry('sortAsc', t('toolbar.sortAsc'), 'table'), entry('sortDesc', t('toolbar.sortDesc'), 'table'), entry('alignNone', t('toolbar.alignNoneLong'), 'table')]
        : []),
      entry('moveDown', t('editor.moveDown'), 'chevronDown', 'Alt+↓'),
      { id: 'editor.replace', label: t('find.commandReplace'), group, symbol: 'search', keys: t('find.keyReplace'), run: () => askFind(true) },
      entry('bold', t('editorMenu.bold'), 'bold', t('editorMenu.keyBold')),
      entry('italic', t('editorMenu.italic'), 'italic', t('editorMenu.keyItalic')),
      entry('strike', t('editorMenu.strike'), 'strike'),
      entry('highlight', t('editorMenu.highlight'), 'highlight'),
      entry('code', t('editorMenu.code'), 'code'),
      entry('clear', t('toolbar.clear'), 'clearFormat'),
      entry('text', s('text')),
      entry('h1', s('h1'), 'heading'),
      entry('h2', s('h2'), 'heading'),
      entry('h3', s('h3'), 'heading'),
      entry('quote', s('quote'), 'quote'),
      entry('bulletList', s('bulletList'), 'listBullet'),
      entry('orderedList', s('orderedList'), 'listOrdered'),
      entry('taskList', s('taskList'), 'listTask'),
      entry('codeBlock', s('code'), 'codeBlock'),
      entry('wikiLink', s('wikiLink'), 'link'),
      entry('embed', s('embed'), 'embed'),
      entry('callout', s('callout'), 'info'),
      entry('table', s('table'), 'table'),
      entry('math', s('math'), 'sigma'),
      entry('divider', s('divider')),
      entry('attachment', s('attachment'), 'clip'),
      ...(immich.connected ? [entry('immich', s('immich'), 'images')] : []),
      entry('drawing', s('drawing'), 'draw'),
      { id: 'editor.design', label: t('designs.dialog.title'), group, symbol: 'palette', run: () => setDesigning(true) },
      entry('undo', t('toolbar.undo'), 'undo'),
      entry('redo', t('toolbar.redo'), 'redo'),
    ]
  })

  // The file's line numbers: the body starts on the line after the front matter (its lines end with a line break).
  useEffect(() => {
    ready?.lineNumbers(lines ? head.split('\n').length : null)
  }, [ready, lines, head])

  if (problem) return <p className="text-sm text-bad-500">{t('note.editorFailed')}</p>

  const toolbar = !readOnly
  const target: ToolbarTarget | null = mode === 'visual' ? ready : sourceTarget
  const findBar =
    toolbar && mode === 'visual' && finding && ready ? (
      <FindBar
        key={path}
        editor={ready}
        focus={finding}
        replacing={replacing}
        onReplacing={setReplacing}
        onClose={() => setFinding(null)}
      />
    ) : null
  return (
    <div
      className={'nx-note-editor' + (toolbar && !toolbarOff ? ' pb-14 sm:pb-0' : '')}
      data-lines={lines ? 'on' : undefined}
      onKeyDown={(event) => {
        findKeys(event)
        stepKeys(event)
      }}
    >
      {toolbar &&
        (toolbarOff ? (
          <>
            <ShowToolbar
              onShow={() => {
                rememberToolbar(false)
                setToolbarOff(false)
                if (mode === 'source') sourceField.current?.focus()
                else engine.current?.view.focus()
              }}
            />
            {findBar && <div className="sticky top-0 z-20 -mx-1 mb-3 rounded-xl border border-ink-700 bg-ink-900/95 px-1.5 backdrop-blur">{findBar}</div>}
          </>
        ) : (
          <EditorToolbar
            editor={target}
            findBar={findBar}
            onFind={mode === 'visual' ? () => askFind(false) : undefined}
            ai={aiReady && mode === 'visual' ? () => aiMenu(t, setAiAsk) : undefined}
            mode={mode}
            onMode={(next) => onMode?.(next)}
            onHide={() => {
              rememberToolbar(true)
              setToolbarOff(true)
            }}
            lines={lines}
            onLines={() => {
              rememberLines(!lines)
              setLines(!lines)
            }}
            openMenu={menu.open}
            immich={immich.connected}
          />
        ))}
      {mode === 'visual' && (
        <Properties
          key={head === '' ? 'none' : 'head'}
          head={head}
          readOnly={readOnly}
          onChange={(next) => {
            headRef.current = next
            setHead(next)
            latest.current.onChange()
          }}
        />
      )}
      {mode === 'source' ? (
        <SourceLines lines={lines} text={source}>
        <textarea
          ref={sourceField}
          value={source}
          readOnly={readOnly}
          spellCheck={false}
          aria-label={t('note.sourceLabel')}
          onChange={(event) => {
            sourceRef.current = event.target.value
            setSource(event.target.value)
            latest.current.onChange()
            sourceMoved()
          }}
          onKeyDown={(event) => {
            // The keys of the visual editor for bold and italic.
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || readOnly) return
            const command = ({ b: 'bold', i: 'italic' } as const)[event.key.toLowerCase() as 'b' | 'i']
            if (!command) return
            event.preventDefault()
            sourceTarget.run(command)
          }}
          wrap={lines ? 'off' : undefined}
          className={
            'nx-source block min-h-[40vh] w-full resize-none overflow-y-hidden bg-transparent font-mono text-[13px] leading-6 text-mist-200 outline-none' +
            (lines ? ' overflow-x-auto pl-14' : '')
          }
        />
        </SourceLines>
      ) : (
        <div
          ref={host}
          className="nx-editor-host"
          onContextMenu={openMenu}
          onMouseDownCapture={(event) => {
            const found = event.button === 0 ? picturesAt(event.clientX, event.clientY) : null
            if (found) pressed.current = { found, at: event.timeStamp }
          }}
          onDoubleClick={(event) => {
            const last = pressed.current
            if (!last || event.timeStamp - last.at > 800) return
            pressed.current = null
            event.preventDefault()
            setViewing(last.found)
          }}
        />
      )}
      {menu.element}
      {immich.element}
      {mode !== 'source' && <PdfWidgets host={host} />}
      {mode !== 'source' && <InkWidgets host={host} />}
      {mode !== 'source' && (
        <DesignWidgets host={host} note={readOnly ? undefined : path} view={readOnly ? undefined : () => engine.current?.view ?? null} onPlaced={knowDesignPicture} />
      )}
      {designing && <DesignDialog note={path} onPlaced={placeDesign} onClose={() => setDesigning(false)} />}
      {viewing && (
        <ImageViewer pictures={viewing.pictures} start={viewing.start} archive={baseName(path).replace(/\.md$/i, '')} onClose={() => setViewing(null)} />
      )}
      {onShowThread && <CommentPeek state={peekState} onShowThread={onShowThread} />}
      {aiAsk && ready && (
        <AiDialog engine={ready} ask={aiAsk} notePath={path} onClose={() => setAiAsk(null)} onNotice={(text) => onNotice?.(text)} />
      )}
      {pickingTemplate && (
        <TemplatePicker space={path.split('/')[0]} onPick={(template) => void insertTemplate(template)} onClose={() => setPickingTemplate(false)} />
      )}
      {extracting && (
        <NameDialog
          title={t('extract.title')}
          label={t('extract.name')}
          initial={extracting.name}
          maxLength={120}
          onSave={(name) => void extract(name)}
          onCancel={() => setExtracting(null)}
        />
      )}
    </div>
  )
})

/** The file's line numbers beside the Markdown view: a column that scrolls with the text, which then does not wrap. */
function SourceLines({ lines, text, children }: { lines: boolean; text: string; children: ReactNode }) {
  const column = useRef<HTMLDivElement>(null)
  if (!lines) return <>{children}</>
  const numbers = Array.from({ length: text.split('\n').length }, (_, index) => index + 1).join('\n')
  return (
    <div
      className="relative"
      onScrollCapture={(event) => {
        if (column.current) column.current.style.transform = `translateY(${-(event.target as HTMLElement).scrollTop}px)`
      }}
    >
      {children}
      <div aria-hidden="true" className="pointer-events-none absolute top-0 bottom-0 left-0 w-11 overflow-hidden" data-testid="source-lines">
        <div ref={column} className="pr-2 text-right font-mono text-[11px] leading-6 whitespace-pre text-mist-600">
          {numbers}
        </div>
      </div>
    </div>
  )
}

/**
 * One change into the Markdown view's field. `insertText` goes through the browser's own editing, so that its undo
 * takes the change back like something typed; where a browser refuses it, the text is set and the change announced.
 */
function writeSource(field: HTMLTextAreaElement, change: SourceEdit): void {
  field.setSelectionRange(change.from, change.to)
  if (change.insert !== field.value.slice(change.from, change.to)) {
    if (!document.execCommand('insertText', false, change.insert)) {
      field.setRangeText(change.insert, change.from, change.to, 'end')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }
  field.setSelectionRange(change.select[0], change.select[1])
}
