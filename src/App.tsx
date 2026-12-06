import { useEffect, useRef, useState } from 'react'
import { BoardTextPage } from './components/BoardTextPage'
import { FolderZoneEditor } from './components/FolderZoneEditor'
import { copyMediaFile, PHOTO_BUCKET, uploadPhoto } from './lib/photos'
import { copySound, recordingType, searchSounds, SOUND_BUCKET, soundUrl, uploadSound } from './lib/sounds'
import { type Clip, clipMedia, copyCells, pasteClip } from './lib/clipboard'
import { PhotoImport } from './components/PhotoImport'
import { BoardGrid } from './components/BoardGrid'
import { CellEditor } from './components/CellEditor'
import type { SoundsApi } from './components/SoundPicker'
import { Creator } from './components/Creator'
import { SentenceBar } from './components/SentenceBar'
import { SettingsPanel } from './components/SettingsPanel'
import { TapLog } from './components/TapLog'
import { LibrariesPage } from './components/LibrariesPage'
import { CellSearch } from './components/CellSearch'
import { type CellHit, pageOfCell } from './lib/search'
import { buildFolder, buildQuickChat, sortCells, starterLibrary } from './lib/generator'
import { boardGroups, FOLDER_NEXT, FOLDER_PREV, folderArea, groupAt, isExpansionFolder, inlineFolder, boardsInside, moveCellToBoard, moveTargets, normalizeLibrary, relayoutBoard, resizeLibrary } from './lib/layout'
import { classify, realize, sentenceText, verbFormFor } from './lib/grammar'
import { bestPicto } from './lib/arasaac'
import { supabase, webStore } from './lib/cloud'
import { STARTER_NAME, useLibraries } from './lib/useCloudSync'
import { categoryFor, missingWords } from './lib/catalog'
import { buildPool, DEFAULT_DYNAMIC, predictionKey, predictiveHighlights } from './lib/predict'
import { DynamicConfigPanel } from './components/DynamicConfigPanel'
import { speak } from './lib/speech'
import { loadSettings, saveSettings } from './lib/storage'
import { LoginScreen } from './components/LoginScreen'
import { tapManager, tapRef } from './lib/tap'
import type { Board, Category, Cell, Library, Settings } from './lib/types'
import { uid } from './lib/types'

type EditTarget = { cell: Cell; isNew: boolean } | null

/** Dentro de una carpeta: palabras de su categoría del catálogo que aún no están */
/**
 * Solo en desarrollo con «?local» (sin cuenta): las grabaciones se quedan en la memoria del navegador
 * (se pierden al recargar) para poder probar «🎙 Grabar» sin tocar ninguna cuenta real.
 */
const devSounds = new Map<string, string>()
function devSoundsApi(play: (path: string) => void): SoundsApi {
  return {
    search: async () => {
      throw new Error('Sin cuenta («?local») no se busca en Freesound; prueba a grabar.')
    },
    pick: async () => {
      throw new Error('Sin cuenta no se pueden guardar sonidos de Freesound.')
    },
    record: async (audio, mime) => {
      const path = `local/${uid('sonido')}.${recordingType(mime).ext}`
      devSounds.set(path, URL.createObjectURL(audio))
      return path
    },
    play,
  }
}

function folderSuggestions(board: Board, lib: Library): { category: string; words: string[] } | undefined {
  if (board.id === lib.rootId) return undefined
  const labels = board.cells.map((c) => c.label)
  const category = categoryFor(board.name, labels)
  if (!category) return undefined
  const words = missingWords(category, labels)
  return words.length ? { category, words } : undefined
}

export default function App() {
  const [settings, setSettings] = useState<Settings>(() => loadSettings())
  const [history, setHistory] = useState<string[]>([])
  const [sentence, setSentence] = useState<Cell[]>([])
  const [editing, setEditing] = useState(false)
  const [editTarget, setEditTarget] = useState<EditTarget>(null)
  const [showCreator, setShowCreator] = useState(false)
  const [creatorText, setCreatorText] = useState('') // texto con el que se abre el creador (el de un cuestionario)
  const [openMenu, setOpenMenu] = useState<'size' | 'dyn' | null>(null) // desplegables de la barra de edición
  const [showPhoto, setShowPhoto] = useState(false)
  // Los desplegables se cierran al pulsar fuera
  useEffect(() => {
    if (!openMenu) return
    const close = (e: PointerEvent) => !(e.target as Element).closest?.('.popover-wrap') && setOpenMenu(null)
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [openMenu]) // «Fichas desde foto» en el tablero que se edita
  const [showText, setShowText] = useState(false) // «Tablero escrito»: todo el tablero como texto
  const [showSettings, setShowSettings] = useState(false)
  // «Mis tableros» es otra página (con dirección propia: #tableros, y el botón Atrás del navegador vuelve)
  const [showLibraries, setShowLibrariesState] = useState(() => window.location.hash === '#tableros')
  useEffect(() => {
    const onHash = () => setShowLibrariesState(window.location.hash === '#tableros')
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const setShowLibraries = (show: boolean) => {
    if (show === (window.location.hash === '#tableros')) return
    if (show) window.location.hash = 'tableros'
    else {
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
      setShowLibrariesState(false)
    }
  }
  const [moving, setMoving] = useState<{ id: string; from: string } | null>(null) // celda que se está moviendo y su tablero
  // Copiar y pegar (edición): fichas marcadas en el tablero que se edita y lo copiado, que se conserva al
  // cambiar de carpeta o de tablero (solo en la memoria de la página: se pierde al recargar)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [selecting, setSelecting] = useState(false) // «☐ Seleccionar»: cada clic marca o desmarca
  const [clip, setClip] = useState<Clip | null>(null)
  const [pasting, setPasting] = useState(false)
  const pastingRef = useRef(false) // dos Ctrl+V seguidos: un solo pegado
  const clipKeys = useRef<{ copy: () => boolean; paste: () => boolean } | null>(null) // para Ctrl/Cmd+C y V
  // Modo dinámico: página del momento actual y, en edición, vista previa de un momento
  // En edición: probar cómo se ve tras una frase (null = editar las fichas)
  const [preview, setPreview] = useState<Cell[] | null>(null)
  const [showDynConfig, setShowDynConfig] = useState(false)
  const [folderPage, setFolderPage] = useState(0) // carpeta abierta en su zona: página
  const nextFolderPage = useRef(0) // al ir a una ficha buscada: la página de la carpeta en la que sale
  const [showSearch, setShowSearch] = useState(false)
  const [found, setFound] = useState<string | null>(null) // ficha buscada: se resalta unos segundos
  useEffect(() => {
    if (!found) return
    const t = window.setTimeout(() => setFound(null), 4000)
    return () => window.clearTimeout(t)
  }, [found])
  const [notice, setNotice] = useState('')
  const [clearing, setClearing] = useState(0) // > 0: cuenta atrás de borrado en curso (cambia para reiniciar la animación)
  const clearTimer = useRef<number | undefined>(undefined)
  const clearGen = useRef(0)

  useEffect(() => {
    if (!notice) return
    const t = window.setTimeout(() => setNotice(''), 8000)
    return () => window.clearTimeout(t)
  }, [notice])

  tapManager.settings = settings

  // Tableros (varios por usuario) y sincronización en la nube
  const cloud = useLibraries({
    supabase,
    store: webStore,
    makeStarter: starterLibrary,
    onOpened: () => (setHistory([]), setSentence([]), setEditing(false)),
    // Privacidad en ordenadores compartidos: al salir no quedan tableros en el navegador
    onSignedOut: () => {
      cloud.wipeLocal()
      window.location.reload()
    },
  })
  const { lib, setLib, readOnly } = cloud
  // Dónde se está editando ahora (para no pegar en otro sitio si cambia mientras se copian fotos)
  const whereRef = useRef({ lib: cloud.activeId, board: '', editing })

  // La selección es del tablero que se edita: se borra al cambiar de carpeta o de tablero y al salir de edición
  useEffect(() => {
    setSelected((s) => (s.size ? new Set() : s))
    if (!editing) setSelecting(false)
  }, [history, editing, cloud.activeId])

  // Edición: copia al entrar, para poder salir sin guardar («Cancelar» la recupera)
  const beforeEdit = useRef<typeof lib>(null)
  useEffect(() => {
    beforeEdit.current = editing ? lib : null
  }, [editing]) // eslint-disable-line react-hooks/exhaustive-deps
  const editChanged = () => !!beforeEdit.current && !!lib && JSON.stringify(beforeEdit.current) !== JSON.stringify(lib)
  const discardEdits = () => {
    const before = beforeEdit.current
    if (before) {
      setLib(before)
      setHistory((h) => h.filter((id) => before.boards[id])) // carpetas creadas al editar ya no existen
    }
    setEditing(false)
    setMoving(null)
    setEditTarget(null)
  }
  const settingsRef = useRef(settings)
  settingsRef.current = settings

  useEffect(() => saveSettings(settings), [settings])
  useEffect(() => {
    setFolderPage(nextFolderPage.current)
    nextFolderPage.current = 0
  }, [history])
  // Modo predictivo: tras cada palabra, si todo lo que encaja está en una carpeta, se abre sola
  const predKey = predictionKey(sentence)
  useEffect(() => {
    if (!lib || editing || !sentence.length) return
    const r = lib.boards[lib.rootId]
    if (!r?.dynamic?.enabled) return
    const { autoOpen } = predictiveHighlights(lib, { ...DEFAULT_DYNAMIC, ...r.dynamic }, sentence)
    if (autoOpen && lib.boards[autoOpen]) setHistory([autoOpen])
  }, [predKey]) // eslint-disable-line react-hooks/exhaustive-deps
  // Todos los tableros con la cuadrícula del principal (también los que llegan de otro dispositivo)
  useEffect(() => {
    if (!lib || readOnly || cloud.downloading) return
    const n = normalizeLibrary(lib)
    if (n !== lib) setLib(n, { record: false }) // ajuste automático: no se deshace
  }, [lib])

  // Deshacer / rehacer con el teclado (en un campo de texto, Ctrl+Z sigue deshaciendo el texto)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || readOnly) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return
      const key = e.key.toLowerCase()
      // Copiar / pegar fichas (solo en edición y si hay fichas marcadas o algo copiado; si no, lo normal)
      if ((key === 'c' || key === 'v') && !e.shiftKey && !e.altKey) {
        if (key === 'c' && window.getSelection()?.toString()) return // texto seleccionado: se copia el texto
        if (clipKeys.current?.[key === 'c' ? 'copy' : 'paste']()) e.preventDefault()
        return
      }
      const wantsRedo = (key === 'z' && e.shiftKey) || key === 'y'
      if (key !== 'z' && key !== 'y') return
      e.preventDefault()
      const done = wantsRedo ? cloud.redo() : cloud.undo()
      if (done) setNotice(wantsRedo ? 'Rehecho.' : 'Deshecho. (Ctrl+Shift+Z para rehacer)')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [cloud.undo, cloud.redo, readOnly]) // eslint-disable-line react-hooks/exhaustive-deps

  const newStarter = async () => cloud.create(await starterLibrary(), STARTER_NAME)

  // Celdas que se quedaron sin pictograma (sin conexión, error de red...): se reintenta una vez por sesión
  const repaired = useRef<string | null>(null)
  useEffect(() => {
    if (!lib || readOnly || cloud.downloading || repaired.current === cloud.activeId) return
    repaired.current = cloud.activeId
    const missing = Object.values(lib.boards).flatMap((b) => b.cells.filter((c) => !c.picto).map((c) => ({ board: b.id, cell: c })))
    if (!missing.length) return
    void (async () => {
      const found = new Map<string, number>()
      for (const { cell } of missing) {
        const proper = cell.category === 'person' && /^\p{Lu}/u.test(cell.label) // nombres propios: solo coincidencia exacta
        const p = await bestPicto(cell.kind === 'folder' ? cell.label.toLowerCase() : cell.label, { exactOnly: proper })
        if (p) found.set(cell.id, p.id)
      }
      if (!found.size) return
      setLib((l) =>
        l && {
          ...l,
          boards: Object.fromEntries(
            Object.entries(l.boards).map(([id, b]) => [
              id,
              { ...b, cells: b.cells.map((c) => (!c.picto && found.has(c.id) ? { ...c, picto: found.get(c.id) } : c)) },
            ]),
          ),
        },
        { record: false }, // pictogramas que se completan solos: no se deshacen
      )
    })()
  }, [lib])

  // La web es para el terapeuta: sin sesión iniciada solo se muestra el acceso
  const player = useRef<HTMLAudioElement | null>(null) // fichas «Sonido» (antes de los return: es un hook)

  if (!cloud.authReady) {
    return (
      <div className="loading">
        <div className="spinner" />
      </div>
    )
  }
  // Solo en desarrollo (localhost): «?local» permite probar sin cuenta. No existe en la versión publicada.
  const devBypass = import.meta.env.DEV && new URLSearchParams(window.location.search).has('local')
  if (!cloud.email && !devBypass) return <LoginScreen cloud={cloud} />

  if (showLibraries) {
    return (
      <LibrariesPage
        cloud={cloud}
        onBack={() => setShowLibraries(false)}
        onCreateFromText={() => {
          setShowLibraries(false)
          setEditing(true)
          setCreatorText('')
          setShowCreator(true)
        }}
        onCreateFromQuestionnaire={(text) => {
          setShowLibraries(false)
          setEditing(true)
          setCreatorText(text)
          setShowCreator(true)
        }}
      />
    )
  }

  if (!lib || cloud.downloading) {
    return (
      <div className="loading">
        <div className="spinner" />
        <p>{cloud.downloading ? `Descargando «${cloud.active?.name ?? 'tablero'}»…` : 'Preparando el tablero…'}</p>
      </div>
    )
  }

  if (showText) {
    return (
      <BoardTextPage
        lib={lib}
        focusBoardId={history[history.length - 1]}
        onClose={() => setShowText(false)}
        onApply={(next) => {
          setLib(next) // un solo paso: Ctrl+Z lo deshace entero
          setHistory((h) => h.filter((id) => next.boards[id]))
          setShowText(false)
          setNotice('Tablero actualizado desde el texto. Si algo no te convence, «↶» o Ctrl+Z lo deshace.')
        }}
      />
    )
  }

  const currentId = history[history.length - 1] ?? lib.rootId
  // Red de seguridad: si falta el tablero (p. ej. borrado desde otro dispositivo), se usa el principal o el primero
  const board: Board | undefined = lib.boards[currentId] ?? lib.boards[lib.rootId] ?? Object.values(lib.boards)[0]
  if (!board) {
    return (
      <div className="loading">
        <p>Este tablero está vacío.</p>
        <button type="button" className="primary" onClick={() => void newStarter()}>
          Crear un tablero de ejemplo
        </button>
        <button type="button" onClick={() => setShowLibraries(true)}>
          Ver mis tableros
        </button>
      </div>
    )
  }

  const say = (text: string, onEnd?: () => void) => speak(text, settingsRef.current, onEnd)

  const cancelAutoClear = () => {
    window.clearTimeout(clearTimer.current)
    clearGen.current += 1
    setClearing(0)
  }
  /** Sin decir la frase: se borra tras N segundos sin tocar nada. Cada toque reinicia la cuenta. */
  const scheduleIdleClear = (length: number) => {
    cancelAutoClear()
    if (!length || !settingsRef.current.autoClear) return
    setClearing(clearGen.current)
    clearTimer.current = window.setTimeout(() => {
      setSentence([])
      setClearing(0)
    }, settingsRef.current.autoClearSeconds * 1000)
  }
  /** Al tocar la barra de la frase: se dice entera y se borra en cuanto termina. */
  const speakSentence = () => {
    cancelAutoClear()
    if (!sentence.length) return
    const gen = clearGen.current
    say(sentenceText(sentence), () => {
      if (gen !== clearGen.current) return // mientras hablaba se tocó otra celda, se borró, etc.
      if (settingsRef.current.clearAfterSpeak) setSentence([])
      else scheduleIdleClear(sentence.length)
    })
  }

  // Carpetas: crear (vacía o con vocabulario) y entrar a editarlas
  // `replace`: una celda que ya existe y pasa a ser carpeta (conserva su sitio y su color)
  const createFolder = async (at: Cell, replace: boolean, name: string, words: string[], picto: number | undefined, folderColor?: Category | 'folder') => {
    const root = lib.boards[lib.rootId] ?? board
    const { board: sub, cell } = await buildFolder(name, words, { rows: root.rows, cols: root.cols })
    const folder: Cell = { ...cell, picto: picto ?? cell.picto, folderColor, row: at.row, col: at.col }
    if (replace) Object.assign(folder, { id: at.id, category: at.category, hidden: at.hidden })
    setLib((l) => {
      if (!l) return l
      const host = l.boards[board.id]
      const cells = replace ? host.cells.map((c) => (c.id === at.id ? folder : c)) : [...host.cells, folder]
      return { ...l, boards: { ...l.boards, [sub.id]: sub, [board.id]: { ...host, cells } } }
    })
    setEditTarget(null)
    setNotice(`Carpeta «${name}» creada. Pulsa sobre ella y «Abrir carpeta» para editar su contenido.`)
  }

  // Modo predictivo: lo que encaja se ve normal y el resto, atenuado (nada cambia de sitio)
  const root = lib.boards[lib.rootId]
  const dynCfg = root?.dynamic?.enabled ? { ...DEFAULT_DYNAMIC, ...root.dynamic } : null
  const previewing = editing && preview !== null
  // En «Charla rápida» no se predice: son frases hechas, todas a la vista
  const inQuickChat = !!root?.quickChat && history.includes(root.quickChat)
  const highlights = dynCfg && !inQuickChat && (!editing || previewing) ? predictiveHighlights(lib, dynCfg, previewing ? preview! : sentence) : null

  // Carpeta abierta: se ve dentro de la zona de carpetas del principal y el resto no se mueve
  const openFolderCell = history.length && root ? root.cells.find((c) => c.kind === 'folder' && c.target === history[0]) : undefined
  const zoneArea = root && openFolderCell ? folderArea(root, openFolderCell.id) : null
  const area = !editing ? zoneArea : null
  const inline = area && root ? inlineFolder(root, board, area, folderPage) : null
  // Editando la carpeta: las fichas se ven donde se usan y solo se colocan dentro de la zona
  const editArea = editing && zoneArea && board.inZone ? zoneArea : null
  const shown = inline?.board ?? board
  // Grupos para el color de las carpetas: los de la carpeta y, si se ve dentro del principal, los de este
  const isRootBoard = board.id === lib.rootId
  // Un «más» abierto: amplía su grupo en la zona de ampliación (no se cierra al elegir una ficha)
  const openIsExpansion = !!(root && openFolderCell && zoneArea && isExpansionFolder(root, openFolderCell))
  const originColor = openIsExpansion ? groupAt(boardGroups(root!, true), openFolderCell!.row, openFolderCell!.col)?.color : undefined
  const shownGroups = [
    ...boardGroups(board, isRootBoard),
    ...(inline && zoneArea && originColor ? [{ id: 'ampliacion', name: '', area: zoneArea, color: originColor }] : []),
    ...(inline && root ? boardGroups(root, true) : []),
  ]

  // «Charla rápida»: frases hechas a un toque. La primera vez se crea con frases de ejemplo.
  const openQuickChat = async () => {
    const existing = root?.quickChat && lib.boards[root.quickChat] ? root.quickChat : null
    if (existing) {
      setHistory((h) => (h[h.length - 1] === existing ? [] : [existing])) // segundo toque: volver
      return
    }
    if (readOnly || !root) return
    const chat = await buildQuickChat({ rows: root.rows, cols: root.cols })
    setLib((l) => (l ? { ...l, boards: { ...l.boards, [chat.id]: chat, [l.rootId]: { ...l.boards[l.rootId], quickChat: chat.id } } } : l))
    setHistory([chat.id])
  }

  const playSound = async (path: string) => {
    const url = devSounds.get(path) ?? (await soundUrl(supabase, path))
    if (!url) return setNotice('No se pudo cargar el sonido (hace falta conexión y sesión iniciada).')
    player.current?.pause()
    player.current = new Audio(url)
    void player.current.play().catch(() => {})
  }

  const onCellTap = (cell: Cell) => {
    if (cell.id === FOLDER_NEXT || cell.id === FOLDER_PREV) {
      setFolderPage((p) => p + (cell.id === FOLDER_NEXT ? 1 : -1))
      return
    }
    if (cell.kind === 'sound') {
      // Solo suena: no entra en la frase ni se vuelve al principal (se pueden tocar varias seguidas)
      if (cell.sound) void playSound(cell.sound)
      scheduleIdleClear(sentence.length)
      return
    }
    if (cell.kind === 'folder') {
      if (!cell.target || !lib.boards[cell.target]) return
      if (history.length && root?.cells.some((c) => c.id === cell.id)) {
        // Una ficha del principal con algo abierto: la misma lo cierra; otra lo cambia (una sola cosa abierta)
        setHistory(history[0] === cell.target ? [] : [cell.target])
      } else setHistory((h) => [...h, cell.target!])
      scheduleIdleClear(sentence.length) // navegar también cuenta como actividad
      return
    }
    const next = [...sentence, cell]
    scheduleIdleClear(next.length)
    setSentence(next)
    if (settings.speakOnTap) say(realize(next)[next.length - 1] || cell.label)
    // Dentro de una carpeta: tras elegir una ficha se vuelve al tablero principal
    if (settings.returnHome && history.length > 0 && !openIsExpansion) setHistory([])
  }

  const updateBoard = (id: string, fn: (b: Board) => Board) =>
    setLib((l) => (l ? { ...l, boards: { ...l.boards, [id]: fn(l.boards[id]) } } : l))

  const saveCell = (cell: Cell, isNew: boolean) => {
    updateBoard(board.id, (b) => ({
      ...b,
      cells: isNew ? [...b.cells, cell] : b.cells.map((c) => (c.id === cell.id ? cell : c)),
    }))
    setEditTarget(null)
  }
  const deleteCell = (id: string) => {
    updateBoard(board.id, (b) => ({ ...b, cells: b.cells.filter((c) => c.id !== id) }))
    setEditTarget(null)
  }
  // El destino puede estar en otro tablero: se navega a él con la ficha «en la mano»
  const moveTo = (id: string, row: number, col: number) => {
    const from = moving?.id === id ? moving.from : board.id
    const cell = lib.boards[from]?.cells.find((c) => c.id === id)
    if (from !== board.id && cell?.kind === 'folder' && cell.target && boardsInside(lib, cell.target).has(board.id))
      return setNotice('Una carpeta no se puede meter dentro de sí misma.')
    setLib((l) => (l ? moveCellToBoard(l, from, id, board.id, row, col) : l))
    setMoving(null)
  }
  // ---------- Copiar y pegar fichas ----------
  const fichas = (n: number) => (n === 1 ? '1 ficha' : `${n} fichas`)
  whereRef.current = { lib: cloud.activeId, board: board.id, editing }
  const copyIds = (ids: Iterable<string>) => {
    const c = copyCells(lib, cloud.activeId, board.id, ids)
    if (!c) return false
    setClip(c)
    setSelected(new Set())
    setSelecting(false)
    setEditTarget(null)
    const folders = c.cells.filter((x) => x.kind === 'folder').length
    setNotice(
      `${fichas(c.cells.length)} copiada${c.cells.length === 1 ? '' : 's'}${folders ? ' (las carpetas, con todo su contenido)' : ''}. ` +
        'Ve a la carpeta o al tablero donde las quieras y pulsa «📥 Pegar» (o Ctrl+V).',
    )
    return true
  }
  const paste = async () => {
    if (!clip || pastingRef.current) return
    const targetBoard = board.id
    const area = editArea
    const check = pasteClip(lib, targetBoard, clip, { area })
    if (!check.ok)
      return setNotice(
        `No caben: has copiado ${fichas(check.needed)} y aquí solo hay ${check.free === 1 ? '1 casilla vacía' : `${check.free} casillas vacías`}. Haz sitio o pega en otra carpeta.`,
      )
    // En otro tablero: sus fotos y sonidos se copian a la carpeta de este (los permisos van por tablero)
    const target = cloud.activeId
    const media = new Map<string, string>()
    let failed = 0
    const { photos, sounds } = clipMedia(clip)
    const files = [...photos.map((p) => [PHOTO_BUCKET, p]), ...sounds.map((p) => [SOUND_BUCKET, p])].filter(([, p]) => !p.startsWith('local/'))
    if (files.length && target && clip.libraryId !== target) {
      if (!cloud.email || !cloud.active?.synced) failed = files.length
      else {
        pastingRef.current = true
        setPasting(true)
        await Promise.all(
          files.map(([bucket, path]) =>
            copyMediaFile(supabase, bucket, path, target)
              .then((to) => void media.set(path, to))
              .catch(() => void (failed += 1)),
          ),
        )
        pastingRef.current = false
        setPasting(false)
        const now = whereRef.current
        if (now.lib !== target || now.board !== targetBoard || !now.editing)
          return setNotice('No se ha pegado: mientras se copiaban las fotos cambiaste de tablero o saliste de la edición. Vuelve a pulsar «📥 Pegar».')
      }
    }
    let done = false
    setLib((l) => {
      if (!l) return l
      const r = pasteClip(l, targetBoard, clip, { area, media, keepExpansion: clip.libraryId === target })
      done = r.ok
      return r.ok ? r.lib : l
    })
    if (!done) return setNotice('No se ha pegado: el tablero ha cambiado mientras tanto y ya no hay sitio. Vuelve a intentarlo.')
    setNotice(
      `${fichas(clip.cells.length)} pegada${clip.cells.length === 1 ? '' : 's'}. Se puede deshacer con «↶» o Ctrl+Z.` +
        (failed ? ` Ojo: ${failed === 1 ? '1 foto o sonido no se pudo copiar' : `${failed} fotos o sonidos no se pudieron copiar`} a este tablero (hace falta conexión); se ven mientras tengas acceso al tablero de origen.` : ''),
    )
  }
  const dialogOpen = !!(editTarget || openMenu || showSearch || showSettings || showPhoto || showCreator || showDynConfig)
  clipKeys.current = editing && !previewing && !dialogOpen
    ? {
        copy: () => selected.size > 0 && copyIds(selected),
        paste: () => {
          if (!clip) return false
          void paste()
          return true
        },
      }
    : null

  // Filas y columnas son comunes a todos los tableros: las fichas miden lo mismo en todas partes
  const resize = (rows: number, cols: number) => {
    const next = resizeLibrary(lib, rows, cols)
    if (next) setLib(next)
    else setNotice('No se puede reducir: no queda ninguna fila o columna vacía. Mueve o elimina alguna ficha antes.')
  }
  const reorganize = () => {
    if (!confirm('Esto vuelve a colocar todas las celdas de este tablero por categorías (cambiarán de sitio). ¿Continuar?')) return
    updateBoard(board.id, (b) =>
      relayoutBoard(b, (cells) =>
        sortCells(
          // Personas que se guardaron como nombres (p. ej. "papá" con tilde descompuesta)
          cells.map((c) => (c.kind === 'word' && c.category === 'noun' && classify(c.label) === 'person' ? { ...c, category: 'person' } : c)),
        ),
      ),
    )
    setNotice('Tablero reordenado por categorías.')
  }

  // 🔍 Ir a una ficha buscada: se abren las carpetas que haga falta y se resalta
  const goToHit = (hit: CellHit) => {
    setShowSearch(false)
    const folderCell = hit.path.length && root ? root.cells.find((c) => c.kind === 'folder' && c.target === hit.path[0]) : undefined
    const area = root && folderCell ? folderArea(root, folderCell.id) : null
    nextFolderPage.current = area && root ? pageOfCell(root, hit.board, area, hit.cell.id) : 0
    setHistory(hit.path)
    setFound(hit.cell.id)
  }

  const replaceLibrary = (next: Library) => {
    setLib(next)
    setHistory([])
    setSentence([])
    setShowCreator(false)
  }
  return (
    <div className={`app ${settings.showTapLog && !editing ? 'with-log' : ''}`}>
      <div className="main">
        <nav className="topbar">
          {!editing ? (
            <>
              <div className="nav-btn" data-tap data-label="Inicio" ref={tapRef(() => {
                  setHistory([])
                  scheduleIdleClear(sentence.length)
                })} role="button" aria-label="Inicio">
                🏠 <span>Inicio</span>
              </div>
              <div
                className={`nav-btn ${history.length === 0 ? 'disabled' : ''}`}
                data-tap
                data-label="Atrás"
                ref={tapRef(() => {
                  setHistory((h) => h.slice(0, -1))
                  scheduleIdleClear(sentence.length)
                })}
                role="button"
                aria-label="Atrás"
              >
                ↩ <span>Atrás</span>
              </div>
              <h1 className="board-title">{board.name}</h1>
            </>
          ) : (
            <div className="edit-toolbar">
              <button type="button" onClick={() => cloud.undo()} disabled={!cloud.canUndo} title="Deshacer (Ctrl+Z)" aria-label="Deshacer">↶</button>
              <button type="button" onClick={() => cloud.redo()} disabled={!cloud.canRedo} title="Rehacer (Ctrl+Shift+Z)" aria-label="Rehacer">↷</button>
              {history.length > 0 && (
                <button type="button" onClick={() => setHistory((h) => h.slice(0, -1))} title="Volver al tablero anterior">
                  ↩ Volver
                </button>
              )}
              <input
                className="board-name-input"
                value={board.name}
                onChange={(e) => updateBoard(board.id, (b) => ({ ...b, name: e.target.value }))}
                aria-label="Nombre del tablero"
              />
              <span className="popover-wrap">
                <button type="button" onClick={() => setOpenMenu((m) => (m === 'size' ? null : 'size'))} title="Filas y columnas (las mismas en todos los tableros) y zona de carpetas" aria-expanded={openMenu === 'size'}>
                  ▦ {board.rows} × {board.cols}
                </button>
                {openMenu === 'size' && (
                  <div className="popover" role="dialog" aria-label="Filas y columnas">
                    <div className="row">
                      <span className="muted">Filas</span>
                      <button type="button" onClick={() => resize(board.rows - 1, board.cols)} aria-label="Quitar fila">−</button>
                      <strong>{board.rows}</strong>
                      <button type="button" onClick={() => resize(board.rows + 1, board.cols)} aria-label="Añadir fila">+</button>
                    </div>
                    <div className="row">
                      <span className="muted">Columnas</span>
                      <button type="button" onClick={() => resize(board.rows, board.cols - 1)} aria-label="Quitar columna">−</button>
                      <strong>{board.cols}</strong>
                      <button type="button" onClick={() => resize(board.rows, Math.min(16, board.cols + 1))} aria-label="Añadir columna">+</button>
                    </div>
                    {board.id === lib.rootId && (
                      <FolderZoneEditor
                        key={board.rows * 100 + board.cols}
                        root={board}
                        onApply={(next) => {
                          updateBoard(board.id, () => next)
                          setOpenMenu(null)
                          setNotice('Zona de carpetas guardada. Las carpetas se abren ahora ahí. Se puede deshacer con «↶» o Ctrl+Z.')
                        }}
                      />
                    )}
                  </div>
                )}
              </span>
              {board.id === lib.rootId && (
                <span className="dyn-switch">
                  <label className="switch" title="Modo predictivo: en cada momento se resalta lo que tiene sentido decir a continuación (nada cambia de sitio)">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={!!dynCfg}
                      onChange={() => {
                        updateBoard(board.id, (b) => ({ ...b, dynamic: { ...DEFAULT_DYNAMIC, ...b.dynamic, enabled: !b.dynamic?.enabled } }))
                        setPreview(null)
                      }}
                    />
                    <span className="switch-track" aria-hidden />
                    <span>Predictivo</span>
                  </label>
                  {dynCfg && (
                    <span className="popover-wrap">
                      <button
                        type="button"
                        className={preview !== null ? 'primary' : ''}
                        onClick={() => setOpenMenu((m) => (m === 'dyn' ? null : 'dyn'))}
                        aria-label="Modo predictivo: probar y configurar"
                        title="Probar y configurar el modo predictivo"
                        aria-expanded={openMenu === 'dyn'}
                      >
                        ⚙︎
                      </button>
                      {openMenu === 'dyn' && (
                        <div className="popover" role="dialog" aria-label="Modo predictivo">
                          <label>
                            Ver el tablero como
                            <select
                              value={preview === null ? 'edit' : preview.length === 0 ? 'start' : preview.length === 1 ? 'subject' : preview[1].id}
                              onChange={(e) => {
                                const v = e.target.value
                                const subject = board.cells.find((c) => c.category === 'pronoun') ?? board.cells.find((c) => c.category === 'person')
                                const verb = buildPool(lib).find((p) => p.cell.id === v)?.cell
                                setPreview(v === 'edit' ? null : v === 'start' ? [] : v === 'subject' ? (subject ? [subject] : []) : subject && verb ? [subject, verb] : verb ? [verb] : [])
                              }}
                              aria-label="Probar el modo predictivo"
                            >
                              <option value="edit">Editar fichas (sin probar)</option>
                              <option value="start">Probar: al empezar</option>
                              <option value="subject">Probar: tras la persona</option>
                              {buildPool(lib)
                                .filter((p) => p.cell.category === 'verb')
                                .map((p) => (
                                  <option key={p.cell.id} value={p.cell.id}>
                                    Probar: tras «{p.cell.label}»
                                  </option>
                                ))}
                            </select>
                          </label>
                          <button type="button" onClick={() => (setShowDynConfig(true), setOpenMenu(null))}>Configurar…</button>
                        </div>
                      )}
                    </span>
                  )}
                </span>
              )}
              <button
                type="button"
                className={selecting ? 'primary' : ''}
                onClick={() => (setSelecting((v) => !v), setMoving(null))}
                aria-pressed={selecting}
                title="Seleccionar fichas para copiarlas (también con Mayús+clic o ⌘/Ctrl+clic)"
              >
                {selecting ? '☑' : '☐'}<span className="btn-text"> Seleccionar</span>
              </button>
              {clip && (
                <button
                  type="button"
                  onClick={() => void paste()}
                  disabled={pasting || previewing}
                  title="Pegar lo copiado en las casillas vacías de este tablero (Ctrl/Cmd+V)"
                >
                  📥<span className="btn-text"> {pasting ? 'Pegando…' : `Pegar (${clip.cells.length})`}</span>
                </button>
              )}
              <button type="button" onClick={reorganize} title="Reordenar por categorías: vuelve a colocar las celdas por columnas de categoría" aria-label="Reordenar por categorías">
                ⇅
              </button>
            </div>
          )}
          <div className="topbar-tools">
            {!editing && (
              <button type="button" onClick={() => setShowSearch(true)} title="Buscar una ficha en todos los tableros" aria-label="Buscar una ficha">
                🔍
              </button>
            )}
            {!editing && (
              <button type="button" onClick={() => setShowLibraries(true)} title="Mis tableros: cambiar, crear, compartir">
                📚<span className="btn-text"> Mis tableros</span>
              </button>
            )}
            {editing && (
              <button type="button" onClick={() => setShowText(true)} title="Ver y editar todo el tablero como texto">
                📝<span className="btn-text"> Texto</span>
              </button>
            )}
            {editing && (
              <button type="button" onClick={() => setShowPhoto(true)} title="Cargar fichas desde una imagen en este tablero">
                📷<span className="btn-text"> Imagen</span>
              </button>
            )}
            {editing && (
              <button
                type="button"
                onClick={() => {
                  if (!editChanged() || confirm('¿Salir sin guardar? Se perderán los cambios hechos desde que pulsaste «Editar».')) discardEdits()
                }}
              >
                ✕<span className="btn-text"> Cancelar</span>
              </button>
            )}
            {!readOnly && <button
              type="button"
              className={editing ? 'primary' : ''}
              onClick={() => {
                // Al guardar con cambios: versión de cómo estaba antes de editar (para poder volver a ella)
                if (editing && editChanged() && beforeEdit.current) void cloud.saveVersion('Antes de editar', beforeEdit.current).catch(() => undefined)
                setEditing((e) => !e)
                setMoving(null)
                cancelAutoClear()
              }}
            >
              {editing ? '✓' : '✎'}
              <span className="btn-text">{editing ? ' Guardar' : ' Editar'}</span>
            </button>}
            {!editing && (
              <button type="button" onClick={() => setShowSettings(true)} aria-label="Ajustes">⚙︎</button>
            )}
          </div>
        </nav>


        {editing && (
          <div className={`edit-hint ${moving || selected.size || selecting ? 'moving' : ''}`}>
            {selected.size || selecting ? (
              <>
                {selected.size
                  ? `${fichas(selected.size)} seleccionada${selected.size === 1 ? '' : 's'}.`
                  : 'Pulsa las fichas que quieras copiar.'}
                <button type="button" className="primary" onClick={() => copyIds(selected)} disabled={!selected.size}>
                  📋 Copiar
                </button>
                <button type="button" onClick={() => (setSelected(new Set()), setSelecting(false))}>
                  Quitar selección
                </button>
              </>
            ) : moving ? (
              <>
                Elige dónde dejar «{lib.boards[moving.from]?.cells.find((c) => c.id === moving.id)?.label}» (si la casilla está ocupada, se intercambian).
                <MoveDestination lib={lib} moving={moving} current={board.id} onGo={setHistory} />
                <button type="button" onClick={() => setMoving(null)}>Cancelar</button>
              </>
            ) : (
              'Pulsa una celda para editarla, una casilla vacía para añadir, arrastra para cambiar de sitio (encima de una carpeta, para meterla dentro) o Mayús+clic (o ⌘/Ctrl+clic) para marcar fichas y copiarlas. Las celdas nunca se mueven solas.'
            )}
          </div>
        )}
        {notice && <div className="notice">{notice}</div>}
        {!editing && board.cells.length === 0 && history.length === 0 && (
          <div className="notice">Tablero vacío. Pulsa «✎ Editar» para añadir fichas, o para crear un tablero entero a partir de un texto o de una foto (✨ Crear tablero).</div>
        )}

        {/* En uso, la barra de frase mide lo mismo que una fila del tablero */}
        <div
          className={`board-stack ${editing ? '' : 'use'}`}
          style={editing ? undefined : { gridTemplateRows: `calc((100% - ${shown.rows * 8}px) / ${shown.rows + 1}) minmax(0, 1fr)` }}
        >
        {!editing && (
          <SentenceBar
            tokens={sentence}
            onSpeak={speakSentence}
            onBackspace={() => {
              scheduleIdleClear(sentence.length - 1)
              setSentence((s) => s.slice(0, -1))
            }}
            onClear={() => {
              cancelAutoClear()
              setSentence([])
            }}
            clearingMs={clearing ? settings.autoClearSeconds * 1000 : 0}
            clearingKey={clearing}
            onQuickChat={root?.quickChat || !readOnly ? () => void openQuickChat() : undefined}
          />
        )}
        <main className="board-area">
          <BoardGrid
            board={shown}
            editing={editing && !previewing}
            onTap={editing ? () => {} : onCellTap}
            dimFor={highlights ? (c) => !highlights.lit.has(c.id) : undefined}
            activeArea={editArea}
            groups={shownGroups}
            openId={inline ? openFolderCell?.id : undefined}
            foundId={editing ? null : found}
            labelFor={settings.conjugateLabels ? (c) => verbFormFor(sentence, c) : undefined}
            onEdit={(cell) => setEditTarget({ cell, isNew: false })}
            onAddAt={(row, col) =>
              setEditTarget({ cell: { id: uid('c'), kind: 'word', label: '', category: 'noun', row, col }, isNew: true })
            }
            movingId={moving?.id}
            selectedIds={selected}
            selecting={selecting}
            onToggleSelect={(cell) =>
              setSelected((s) => {
                const next = new Set(s)
                if (!next.delete(cell.id)) next.add(cell.id)
                return next
              })
            }
            onMoveTo={moveTo}
            onDropInto={(id, folder) => {
              // Soltar encima de una carpeta: se abre con la ficha «en la mano» para elegir dónde dejarla
              if (!folder.target || !lib.boards[folder.target]) return
              setMoving({ id, from: board.id })
              setHistory((h) => [...h, folder.target!])
            }}
            onRenameZone={(zone, name) =>
              updateBoard(board.id, (b) => {
                const zoneLabels = { ...b.zoneLabels }
                if (name === null) delete zoneLabels[zone] // vuelve al nombre por defecto
                else zoneLabels[zone] = name
                return { ...b, zoneLabels }
              })
            }
          />
        </main>
        </div>
      </div>

      {settings.showTapLog && !editing && <TapLog onClose={() => setSettings({ ...settings, showTapLog: false })} />}

      {editTarget && (
        <CellEditor
          cell={editTarget.cell}
          isNew={editTarget.isNew}
          onSave={(c) => saveCell(c, editTarget.isNew)}
          onDelete={editTarget.isNew ? undefined : () => deleteCell(editTarget.cell.id)}
          onStartMove={
            editTarget.isNew
              ? undefined
              : () => {
                  setMoving({ id: editTarget.cell.id, from: board.id })
                  setEditTarget(null)
                }
          }
          onCopy={editTarget.isNew ? undefined : () => copyIds([editTarget.cell.id])}
          onClose={() => setEditTarget(null)}
          onCreateFolder={(name, words, picto, color) => createFolder(editTarget.cell, !editTarget.isNew, name, words, picto, color)}
          suggestions={editTarget.isNew ? folderSuggestions(board, lib) : undefined}
          onUploadPhoto={
            cloud.email && cloud.active?.synced && cloud.activeId && !readOnly ? (blob) => uploadPhoto(supabase, cloud.activeId!, blob) : undefined
          }
          sounds={
            cloud.email && cloud.active?.synced && cloud.activeId && !readOnly
              ? {
                  search: (q) => searchSounds(supabase, q),
                  pick: (r) => copySound(supabase, cloud.activeId!, r),
                  record: (audio, mime) => uploadSound(supabase, cloud.activeId!, audio, mime),
                  play: (path) => void playSound(path),
                }
              : devBypass && !cloud.email
                ? devSoundsApi((path) => void playSound(path))
                : undefined
          }
          expansionBoard={
            !editTarget.isNew && editTarget.cell.kind === 'folder' && board.id === lib.rootId
              ? { rows: board.rows, cols: board.cols, groups: boardGroups(board, true) }
              : undefined
          }
          capacity={(lib.boards[lib.rootId] ?? board).rows * (lib.boards[lib.rootId] ?? board).cols}
          onOpenFolder={
            !editTarget.isNew && editTarget.cell.kind === 'folder' && editTarget.cell.target && lib.boards[editTarget.cell.target]
              ? () => {
                  setHistory((h) => [...h, editTarget.cell.target!])
                  setEditTarget(null)
                }
              : undefined
          }
        />
      )}
      {showSearch && <CellSearch lib={lib} voice={settings.voiceSearch} onPick={goToHit} onClose={() => setShowSearch(false)} />}
      {showCreator && (
        <Creator
          initialText={creatorText}
          onCreate={replaceLibrary}
          onClose={() => setShowCreator(false)}
        />
      )}
      {showPhoto && (
        <PhotoImport
          board={board}
          isRoot={board.id === lib.rootId}
          zone={editArea ?? (board.cells.length === 0 ? zoneArea : null)}
          category={openIsExpansion ? originColor : undefined}
          onClose={() => setShowPhoto(false)}
          onAdd={(r) => {
            updateBoard(board.id, (b) => ({ ...b, cells: r.board.cells }))
            setShowPhoto(false)
            setNotice(
              `${r.added.length} fichas cargadas en «${board.name}»${r.replaced.length ? `, sustituyendo a ${r.replaced.length}` : ''}${r.moved.length ? ` (${r.moved.length} en otro hueco)` : ''}. Se puede deshacer con «↶» o Ctrl+Z.`,
            )
          }}
        />
      )}
      {showDynConfig && root && (
        <DynamicConfigPanel
          config={{ ...DEFAULT_DYNAMIC, ...root.dynamic }}
          onChange={(dynamic) => updateBoard(root.id, (b) => ({ ...b, dynamic }))}
          onClose={() => setShowDynConfig(false)}
        />
      )}
      {showSettings && (
        <SettingsPanel
          settings={settings}
          onChange={setSettings}
          onResetBoards={() => {
            setShowSettings(false)
            void newStarter()
          }}
          onClose={() => setShowSettings(false)}
          cloud={cloud}
        />
      )}
    </div>
  )
}

/** Mientras se mueve una ficha: ir a otro tablero para dejarla allí (no dentro de sí misma si es una carpeta) */
function MoveDestination({ lib, moving, current, onGo }: { lib: Library; moving: { id: string; from: string }; current: string; onGo: (path: string[]) => void }) {
  const targets = moveTargets(lib, moving.from, moving.id)
  if (targets.length < 2) return null
  return (
    <label className="move-destination">
      Llevar a:
      <select
        value={current}
        onChange={(e) => {
          const t = targets.find((x) => x.board.id === e.target.value)
          if (t) onGo(t.path)
        }}
      >
        {!targets.some((t) => t.board.id === current) && <option value={current}>(aquí no se puede)</option>}
        {targets.map(({ board: b, path }) => (
          <option key={b.id} value={b.id}>
            {b.id === lib.rootId ? '🏠 Tablero principal' : `${'\u00a0\u00a0'.repeat(path.length - 1)}📁 ${b.name}`}
          </option>
        ))}
      </select>
    </label>
  )
}
