import { Image } from 'expo-image'
import { useKeepAwake } from 'expo-keep-awake'
import { NavigationBar } from 'expo-navigation-bar'
import { StatusBar } from 'expo-status-bar'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, AppState, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, useWindowDimensions, View } from 'react-native'
import { BoardView } from './src/components/BoardView'
import { CellEditor } from './src/components/CellEditor'
import { Creator } from './src/components/Creator'
import { SentenceBar } from './src/components/SentenceBar'
import { SettingsSheet } from './src/components/SettingsSheet'
import { TapButton } from './src/components/TapButton'
import {
  bestPicto,
  type Board,
  buildFolder,
  buildQuickChat,
  type Category,
  type Cell,
  classify,
  DEFAULT_SETTINGS,
  folderCell,
  starterLibrary,
  generateLibrary,
  type Library,
  boardsInside,
  moveCellToBoard,
  moveTargets,
  type NewCell,
  parseText,
  pictoUrl,
  requestPictoBounds,
  placeCell,
  realize,
  relayoutBoard,
  normalizeLibrary,
  resizeLibrary,
  sentenceText,
  type Settings,
  sortCells,
  STARTER_NAME,
  useLibraries,
  uid,
  verbFormFor,
  DEFAULT_DYNAMIC,
  predictiveHighlights,
  predictionKey,
  categoryFor,
  missingWords,
  zoneOf,
  boardGroups,
  uploadPhoto,
  searchSounds,
  copySound,
  uploadSound,
  folderArea,
  pageOfCell,
  type CellHit,
  groupAt,
  isExpansionFolder,
  insideArea,
  inlineFolder,
  FOLDER_NEXT,
  FOLDER_PREV,
} from './src/shared'
import { speak, warmUpSpeech } from './src/speech'
import { play, prefetchSounds, saveRecording } from './src/soundPlayer'
import { CellSearch } from './src/components/CellSearch'
import { appStore, supabase } from './src/cloud'
import { Btn } from './src/components/Sheet'
import { connectPictoBounds, loadSettings, saveSettings } from './src/storage'
import { tapGuard } from './src/tap'
import { colors, radius } from './src/theme'

type EditTarget = { cell: Cell; isNew: boolean } | null

/** Dentro de una carpeta: palabras de su categoría del catálogo que aún no están */
function folderSuggestions(board: Board, lib: Library): { category: string; words: string[] } | undefined {
  if (board.id === lib.rootId) return undefined
  const labels = board.cells.map((c) => c.label)
  const category = categoryFor(board.name, labels)
  if (!category) return undefined
  const words = missingWords(category, labels)
  return words.length ? { category, words } : undefined
}

export default function App() {
  useKeepAwake() // la pantalla no se apaga mientras se usa el comunicador
  const { width, height } = useWindowDimensions()
  const compact = Math.min(width, height) < 600

  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)
  const [loaded, setLoaded] = useState(false)
  const [history, setHistory] = useState<string[]>([])
  const [sentence, setSentence] = useState<Cell[]>([])
  const [editing, setEditing] = useState(false)
  const [editTarget, setEditTarget] = useState<EditTarget>(null)
  const [showCreator, setShowCreator] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [moving, setMoving] = useState<{ id: string; from: string } | null>(null) // celda que se está moviendo y su tablero
  const [folderPage, setFolderPage] = useState(0) // carpeta abierta en su zona: página
  const nextFolderPage = useRef(0) // al ir a una ficha buscada: la página de la carpeta en la que sale
  const [showSearch, setShowSearch] = useState(false)
  const [found, setFound] = useState<string | null>(null) // ficha buscada (🔍): parpadea unos segundos
  const [notice, setNotice] = useState('')
  const [clearing, setClearing] = useState(0)
  const [area, setArea] = useState({ w: 0, h: 0 }) // espacio útil (sin márgenes) para barra + tablero
  const clearTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const clearGen = useRef(0)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  tapGuard.settings = settings

  // Tableros (varios por usuario) y sincronización en la nube
  const cloud = useLibraries({
    supabase,
    store: appStore,
    makeStarter: starterLibrary,
    onOpened: () => (setHistory([]), setSentence([]), setEditing(false)),
  })
  const { lib, setLib, readOnly } = cloud
  // Al volver a la app (estaba en segundo plano): sincronizar ya, sin esperar a un aviso del servidor
  const syncNow = useRef(cloud.syncNow)
  syncNow.current = cloud.syncNow
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => state === 'active' && void syncNow.current())
    return () => sub.remove()
  }, [])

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
  const newStarter = async () => cloud.create(await starterLibrary(), STARTER_NAME)

  // Arranque: ajustes + motor de voz listo (los tableros los carga useLibraries)
  useEffect(() => {
    void (async () => {
      const [savedSettings] = await Promise.all([loadSettings(), connectPictoBounds()])
      setSettings(savedSettings)
      setLoaded(true)
      void warmUpSpeech(savedSettings)
    })()
  }, [])

  useEffect(() => {
    if (loaded) saveSettings(settings)
  }, [settings, loaded])
  // Todos los tableros con la cuadrícula del principal (también los que llegan de otro dispositivo)
  useEffect(() => {
    if (!lib || readOnly || cloud.downloading) return
    const n = normalizeLibrary(lib)
    if (n !== lib) setLib(n, { record: false }) // ajuste automático: no se deshace
  }, [lib])
  // Modo predictivo: tras cada palabra, si todo lo que encaja está en una carpeta, se abre sola
  useEffect(() => {
    setFolderPage(nextFolderPage.current)
    nextFolderPage.current = 0
  }, [history])
  useEffect(() => {
    if (!found) return
    const t = setTimeout(() => setFound(null), 4000)
    return () => clearTimeout(t)
  }, [found])
  const predKey = predictionKey(sentence)
  useEffect(() => {
    if (!lib || editing || !sentence.length) return
    const r = lib.boards[lib.rootId]
    if (!r?.dynamic?.enabled) return
    const { autoOpen } = predictiveHighlights(lib, { ...DEFAULT_DYNAMIC, ...r.dynamic }, sentence)
    if (autoOpen && lib.boards[autoOpen]) setHistory([autoOpen])
  }, [predKey]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(''), 8000)
    return () => clearTimeout(t)
  }, [notice])

  // Precarga de todos los pictogramas: después funciona sin conexión y sin esperas
  const prefetched = useRef(new Set<number>())
  useEffect(() => {
    if (!lib) return
    const ids = Object.values(lib.boards)
      .flatMap((b) => b.cells.map((c) => c.picto))
      .filter((id): id is number => !!id && !prefetched.current.has(id))
    if (!ids.length) return
    ids.forEach((id) => prefetched.current.add(id))
    void Image.prefetch(ids.map((id) => pictoUrl(id)), 'memory-disk')
    ids.forEach(requestPictoBounds)
  }, [lib])
  // Y de los sonidos de las fichas «Sonido» (se guardan en el dispositivo)
  const prefetchedSounds = useRef(new Set<string>())
  useEffect(() => {
    if (!lib) return
    const paths = Object.values(lib.boards)
      .flatMap((b) => b.cells.map((c) => c.sound))
      .filter((p): p is string => !!p && !prefetchedSounds.current.has(p))
    paths.forEach((p) => prefetchedSounds.current.add(p))
    if (paths.length) prefetchSounds(paths)
  }, [lib])

  // Reintento de pictogramas que faltaron (sin conexión, error de red...), una vez por sesión
  const repaired = useRef<string | null>(null)
  useEffect(() => {
    if (!lib || readOnly || cloud.downloading || repaired.current === cloud.activeId) return
    repaired.current = cloud.activeId
    const missing = Object.values(lib.boards).flatMap((b) => b.cells.filter((c) => !c.picto))
    if (!missing.length) return
    void (async () => {
      const found = new Map<string, number>()
      for (const cell of missing) {
        const proper = cell.category === 'person' && /^\p{Lu}/u.test(cell.label)
        const p = await bestPicto(cell.kind === 'folder' ? cell.label.toLowerCase() : cell.label, { exactOnly: proper })
        if (p) found.set(cell.id, p.id)
      }
      if (!found.size) return
      setLib((l) =>
        l && {
          ...l,
          boards: Object.fromEntries(
            Object.entries(l.boards).map(([id, b]) => [id, { ...b, cells: b.cells.map((c) => (!c.picto && found.has(c.id) ? { ...c, picto: found.get(c.id) } : c)) }]),
          ),
        },
        { record: false }, // pictogramas que se completan solos: no se deshacen
      )
    })()
  }, [lib])

  if (!lib || cloud.downloading) {
    return (
      <View style={[styles.app, styles.center]}>
        <StatusBar hidden />
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={styles.muted}>{cloud.downloading ? `Descargando «${cloud.active?.name ?? 'tablero'}»…` : 'Preparando tableros…'}</Text>
      </View>
    )
  }

  const currentId = history[history.length - 1] ?? lib.rootId
  // Red de seguridad: si falta el tablero (p. ej. borrado desde otro dispositivo), se usa el principal o el primero
  const board: Board | undefined = lib.boards[currentId] ?? lib.boards[lib.rootId] ?? Object.values(lib.boards)[0]
  if (!board) {
    return (
      <View style={[styles.app, styles.center]}>
        <StatusBar hidden />
        <Text style={styles.muted}>Este tablero está vacío.</Text>
        <Btn title="Crear un tablero de ejemplo" kind="primary" onPress={() => void newStarter()} />
      </View>
    )
  }
  const say = (text: string, onEnd?: () => void) => speak(text, settingsRef.current, onEnd)

  // ---------- Borrado automático de la frase ----------
  const cancelAutoClear = () => {
    clearTimeout(clearTimer.current)
    clearGen.current += 1
    setClearing(0)
  }
  /** Sin decir la frase: se borra tras N segundos sin tocar nada. Cada toque reinicia la cuenta. */
  const scheduleIdleClear = (length: number) => {
    cancelAutoClear()
    if (!length || !settingsRef.current.autoClear) return
    setClearing(clearGen.current)
    clearTimer.current = setTimeout(() => {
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
      if (gen !== clearGen.current) return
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
    setNotice(`Carpeta «${name}» creada. Tócala y pulsa «Abrir carpeta» para editar su contenido.`)
  }

  // Modo dinámico (solo el tablero principal y fuera de edición): lo que encaja en el momento de la frase
  const root = lib.boards[lib.rootId]
  const dynCfg = root?.dynamic?.enabled ? { ...DEFAULT_DYNAMIC, ...root.dynamic } : null
  // En «Charla rápida» no se predice: son frases hechas, todas a la vista
  const inQuickChat = !!root?.quickChat && history.includes(root.quickChat)
  const highlights = dynCfg && !inQuickChat && !editing ? predictiveHighlights(lib, dynCfg, sentence) : null
  // Carpeta abierta: se ve dentro de la zona de carpetas del principal y el resto no se mueve
  const openFolderCell = history.length && root ? root.cells.find((c) => c.kind === 'folder' && c.target === history[0]) : undefined
  const zoneArea = root && openFolderCell ? folderArea(root, openFolderCell.id) : null
  const folderZone = !editing ? zoneArea : null
  const shown = folderZone && root ? inlineFolder(root, board, folderZone, folderPage).board : board

  // 🔍 Ir a una ficha buscada: se abren las carpetas que haga falta (en la página en la que sale) y parpadea
  const goToHit = (hit: CellHit) => {
    setShowSearch(false)
    const folderCell = hit.path.length && root ? root.cells.find((c) => c.kind === 'folder' && c.target === hit.path[0]) : undefined
    const hitArea = root && folderCell ? folderArea(root, folderCell.id) : null
    const page = hitArea && root ? pageOfCell(root, hit.board, hitArea, hit.cell.id) : 0
    if (hit.path.join('/') === history.join('/')) setFolderPage(page) // ya estaba abierto: solo la página
    else {
      nextFolderPage.current = page
      setHistory(hit.path)
    }
    setFound(hit.cell.id)
  }
  // Grupos para el color de las carpetas: los de la carpeta y, si se ve dentro del principal, los de este
  // Un «más» abierto: amplía su grupo en la zona de ampliación (no se cierra al elegir una ficha)
  const openIsExpansion = !!(root && openFolderCell && zoneArea && isExpansionFolder(root, openFolderCell))
  const originColor = openIsExpansion ? groupAt(boardGroups(root!, true), openFolderCell!.row, openFolderCell!.col)?.color : undefined
  const shownGroups = [
    ...boardGroups(board, board.id === lib.rootId),
    ...(folderZone && originColor ? [{ id: 'ampliacion', name: '', area: folderZone, color: originColor }] : []),
    ...(folderZone && root ? boardGroups(root, true) : []),
  ]
  // Editando la carpeta: las fichas se ven donde se usan y solo se colocan dentro de la zona
  const editArea = editing && zoneArea && board.inZone ? zoneArea : null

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

  const onCellTap = (cell: Cell) => {
    if (cell.id === FOLDER_NEXT || cell.id === FOLDER_PREV) {
      setFolderPage((p) => p + (cell.id === FOLDER_NEXT ? 1 : -1))
      return
    }
    if (cell.kind === 'sound') {
      // Solo suena: no entra en la frase ni se vuelve al principal (se pueden tocar varias seguidas)
      if (cell.sound) void play({ path: cell.sound }).then((ok) => ok || setNotice('No se pudo cargar el sonido (la primera vez hace falta conexión).'))
      scheduleIdleClear(sentence.length)
      return
    }
    if (cell.kind === 'folder') {
      if (!cell.target || !lib.boards[cell.target]) return
      if (history.length && root?.cells.some((c) => c.id === cell.id)) {
        // Una ficha del principal con algo abierto: la misma lo cierra; otra lo cambia (una sola cosa abierta)
        setHistory(history[0] === cell.target ? [] : [cell.target])
      } else setHistory((h) => [...h, cell.target!])
      scheduleIdleClear(sentence.length)
      return
    }
    const next = [...sentence, cell]
    scheduleIdleClear(next.length)
    setSentence(next)
    if (settings.speakOnTap) say(realize(next)[next.length - 1] || cell.label)
    // Dentro de una carpeta: tras elegir una ficha se vuelve al tablero principal
    if (settings.returnHome && history.length > 0 && !openIsExpansion) setHistory([])
  }

  // ---------- Edición ----------
  const updateBoard = (id: string, fn: (b: Board) => Board) => setLib((l) => (l ? { ...l, boards: { ...l.boards, [id]: fn(l.boards[id]) } } : l))
  const strip = ({ row: _r, col: _c, ...cell }: Cell): NewCell => cell

  const saveCell = (cell: Cell, isNew: boolean) => {
    updateBoard(board.id, (b) => ({ ...b, cells: isNew ? [...b.cells, cell] : b.cells.map((c) => (c.id === cell.id ? cell : c)) }))
    setEditTarget(null)
  }
  const deleteCell = (id: string) => {
    updateBoard(board.id, (b) => ({ ...b, cells: b.cells.filter((c) => c.id !== id) }))
    setEditTarget(null)
  }
  // Filas y columnas son comunes a todos los tableros: las fichas miden lo mismo en todas partes
  const resize = (rows: number, cols: number) => {
    const next = resizeLibrary(lib, rows, cols)
    if (next) setLib(next)
    else setNotice('No se puede reducir: no queda ninguna fila o columna vacía. Mueve o elimina alguna ficha antes.')
  }
  const reorganize = () =>
    Alert.alert('Reordenar por categorías', 'Todas las celdas de este tablero se vuelven a colocar por columnas de categoría (cambiarán de sitio).', [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Reordenar',
        onPress: () => {
          updateBoard(board.id, (b) =>
            relayoutBoard(b, (cells) =>
              sortCells(cells.map((c) => (c.kind === 'word' && c.category === 'noun' && classify(c.label) === 'person' ? { ...c, category: 'person' as const } : c))),
            ),
          )
          setNotice('Tablero reordenado por categorías.')
        },
      },
    ])
  const onTapSlot = (row: number, col: number, cell: Cell | undefined) => {
    if (!cell && editArea && !insideArea(editArea, row, col)) return // fuera de la zona de carpetas
    if (moving) {
      // El destino puede estar en otro tablero (p. ej. sacar una ficha de una carpeta)
      const cell = lib.boards[moving.from]?.cells.find((c) => c.id === moving.id)
      if (moving.from !== board.id && cell?.kind === 'folder' && cell.target && boardsInside(lib, cell.target).has(board.id))
        return setNotice('Una carpeta no se puede meter dentro de sí misma.')
      setLib((l) => (l ? moveCellToBoard(l, moving.from, moving.id, board.id, row, col) : l))
      setMoving(null)
    } else if (cell) setEditTarget({ cell, isNew: false })
    else setEditTarget({ cell: { id: uid('c'), kind: 'word', label: '', category: 'noun', row, col }, isNew: true })
  }

  // Arrastrar una ficha a otra casilla del mismo tablero (si está ocupada, se intercambian)
  const onDropCell = (id: string, row: number, col: number) => {
    const occupied = board.cells.some((c) => c.row === row && c.col === col)
    if (!occupied && editArea && !insideArea(editArea, row, col)) return // fuera de la zona de carpetas
    setLib((l) => (l ? moveCellToBoard(l, board.id, id, board.id, row, col) : l))
    setMoving(null)
  }

  const replaceLibrary = (next: Library) => {
    setLib(next)
    setHistory([])
    setSentence([])
    setShowCreator(false)
  }
  const addToCurrent = (sub: Library) => {
    setLib((l) => {
      if (!l) return l
      const host = l.boards[board.id]
      const known = new Set(host.cells.map((c) => `${c.kind}:${c.label.toLowerCase()}`))
      const incoming = sub.boards[sub.rootId].cells.filter((c) => !known.has(`${c.kind}:${c.label.toLowerCase()}`))
      // Las celdas existentes no se mueven: las nuevas ocupan huecos libres de su zona
      const updated = incoming.reduce((b, c) => placeCell(b, strip(c)), host)
      const outside = updated.cells
        .filter((c) => !host.cells.includes(c))
        .filter((c) => {
          const [s, e] = updated.zones[zoneOf(c)]
          return c.col < s || c.col > e
        })
        .map((c) => `«${c.label}»`)
      const msgs: string[] = []
      if (updated.rows > host.rows) msgs.push(`No había huecos suficientes: se añadieron ${updated.rows - host.rows} fila(s).`)
      if (outside.length) msgs.push(`Su zona estaba llena y se colocaron en la casilla libre más cercana: ${outside.join(', ')}.`)
      if (msgs.length) setNotice(msgs.join(' '))
      const { [sub.rootId]: _root, ...folders } = sub.boards
      return { ...l, boards: { ...l.boards, ...folders, [host.id]: updated } }
    })
    setShowCreator(false)
  }
  const addAsFolder = async (sub: Library) => {
    const folder = await folderCell(sub.boards[sub.rootId])
    setLib((l) => (l ? { ...l, boards: { ...l.boards, ...sub.boards, [board.id]: placeCell(l.boards[board.id], folder) } } : l))
    setShowCreator(false)
  }

  // Toda la pantalla es una cuadrícula: la primera fila (frase y botones) y debajo las filas del
  // tablero, todas del mismo alto y con las mismas columnas
  const gap = compact ? 4 : 6
  // La geometría sale del tablero principal: fichas y barra superior idénticas en todos los tableros
  const grid = lib.boards[lib.rootId] ?? board
  const cellW = area.w ? (area.w - gap * (grid.cols - 1)) / grid.cols : 90
  const barH = area.h ? Math.max(44, (area.h - gap * grid.rows) / (grid.rows + 1)) : 90
  const icon = Math.min(barH, cellW) * 0.32

  return (
    <View style={styles.app}>
      {/* Pantalla completa: sin barra de estado ni barra de navegación de Android */}
      <StatusBar hidden />
      <NavigationBar hidden />
      <View style={styles.row}>
        <View style={[styles.main, { padding: gap }]}>
          <View style={styles.flex} onLayout={(e) => setArea({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
            {!editing ? (
              // Barra única: navegación · frase · borrar · herramientas del terapeuta
              <View style={[styles.useBar, { height: barH, gap, marginBottom: gap }]}>
                <TapButton label="Inicio" onTap={() => (setHistory([]), scheduleIdleClear(sentence.length))} style={[styles.navBtn, { width: cellW }]}>
                  <Text style={{ fontSize: icon }}>🏠</Text>
                  <Text style={styles.navLabel}>Inicio</Text>
                </TapButton>
                <TapButton
                  label="Atrás"
                  disabled={!history.length}
                  onTap={() => (setHistory((h) => h.slice(0, -1)), scheduleIdleClear(sentence.length))}
                  style={[styles.navBtn, { width: cellW }]}
                >
                  <Text style={{ fontSize: icon, color: colors.text }}>↩</Text>
                  <Text style={styles.navLabel}>Atrás</Text>
                </TapButton>
                <SentenceBar
                  tokens={sentence}
                  height={barH}
                  cellWidth={cellW}
                  gap={gap}
                  hint={history.length ? `${board.name} · toca los pictogramas para formar una frase` : 'Toca los pictogramas para formar una frase'}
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
                {/* Herramientas en 4 cuadrados: la lupa ocupa los dos de arriba (es la que usa el niño); ✎ y ⚙︎, abajo */}
                <View style={[styles.tools, { width: cellW, gap }]}>
                  <ToolBtn text="🔍" onPress={() => setShowSearch(true)} small textSize={Math.min(barH / 2, cellW) * 0.6} />
                  <View style={[styles.toolsRow, { gap }]}>
                    {!readOnly && <ToolBtn text="✎" onPress={() => (setEditing(true), cancelAutoClear())} small />}
                    <ToolBtn text="⚙︎" onPress={() => setShowSettings(true)} small />
                  </View>
                </View>
              </View>
            ) : (
              <View style={[styles.editBar, { marginBottom: gap }]}>
                {history.length > 0 && <ToolBtn text="↩ Volver" onPress={() => setHistory((h) => h.slice(0, -1))} />}
                <TextInput style={styles.nameInput} value={board.name} onChangeText={(t) => updateBoard(board.id, (b) => ({ ...b, name: t }))} />
                <Text style={styles.muted}>Filas</Text>
                <ToolBtn text="−" onPress={() => resize(board.rows - 1, board.cols)} />
                <Text style={styles.count}>{board.rows}</Text>
                <ToolBtn text="+" onPress={() => resize(board.rows + 1, board.cols)} />
                <Text style={styles.muted}>Columnas</Text>
                <ToolBtn text="−" onPress={() => resize(board.rows, board.cols - 1)} />
                <Text style={styles.count}>{board.cols}</Text>
                <ToolBtn text="+" onPress={() => resize(board.rows, Math.min(16, board.cols + 1))} />
                <ToolBtn text="↶" onPress={() => cloud.undo()} small />
                <ToolBtn text="↷" onPress={() => cloud.redo()} small />
                <ToolBtn text={compact ? '⇅' : '⇅ Reordenar'} onPress={reorganize} />
                {board.id === lib.rootId && (
                  <View style={styles.switchTool}>
                    <Switch
                      value={!!board.dynamic?.enabled}
                      onValueChange={(on) => updateBoard(board.id, (b) => ({ ...b, dynamic: { ...DEFAULT_DYNAMIC, ...b.dynamic, enabled: on } }))}
                    />
                    <Text style={styles.switchToolText}>Predictivo</Text>
                  </View>
                )}
                <ToolBtn text={compact ? '✨' : '✨ Crear tablero'} onPress={() => setShowCreator(true)} />
                <ToolBtn
                  text="✕ Cancelar"
                  onPress={() =>
                    editChanged()
                      ? Alert.alert('¿Salir sin guardar?', 'Se perderán los cambios hechos desde que pulsaste «Editar».', [
                          { text: 'Seguir editando', style: 'cancel' },
                          { text: 'Salir sin guardar', style: 'destructive', onPress: discardEdits },
                        ])
                      : discardEdits()
                  }
                />
                <ToolBtn
                  text="✓ Guardar"
                  primary
                  onPress={() => {
                    // Al guardar con cambios: versión de cómo estaba antes de editar (para poder volver a ella)
                    if (editChanged() && beforeEdit.current) void cloud.saveVersion('Antes de editar', beforeEdit.current).catch(() => undefined)
                    setEditing(false)
                    setMoving(null)
                  }}
                />
              </View>
            )}

          {editing && (
            <View style={styles.hintRow}>
              <Text style={[styles.hint, !!moving && { color: colors.accent, fontWeight: '700' }]}>
                {moving
                  ? 'Toca la casilla de destino (si está ocupada, se intercambian), aquí o en otro tablero:'
                  : 'Toca una celda para editarla o una casilla vacía para añadir. Arrastra una ficha para cambiarla de casilla (si está ocupada, se intercambian).'}
              </Text>
              {moving && (
                <ScrollView horizontal style={styles.moveTargets} contentContainerStyle={{ gap: 6 }}>
                  {moveTargets(lib, moving.from, moving.id)
                    .filter((t) => t.board.id !== board.id)
                    .map((t) => (
                      <ToolBtn key={t.board.id} small text={t.board.id === lib.rootId ? '🏠 Principal' : `📁 ${t.board.name}`} onPress={() => setHistory(t.path)} />
                    ))}
                </ScrollView>
              )}
              {moving && <ToolBtn text="Cancelar" onPress={() => setMoving(null)} />}
            </View>
          )}
          {!!notice && <Text style={styles.notice}>{notice}</Text>}
          {!editing && board.cells.length === 0 && history.length === 0 && (
            <Text style={styles.notice}>Tablero vacío. Añade fichas desde el ordenador (se sincronizan solas) o pulsa Editar.</Text>
          )}

          <View style={styles.boardArea}>
            <BoardView
              board={shown}
              dimFor={highlights ? (c) => !highlights.lit.has(c.id) : undefined}
              activeArea={editArea}
              groups={shownGroups}
              openId={folderZone ? openFolderCell?.id : undefined}
              foundId={editing ? null : found}
              editing={editing}
              gap={gap}
              labelFor={settings.conjugateLabels ? (c) => verbFormFor(sentence, c) : undefined}
              onTapCell={onCellTap}
              onTapSlot={onTapSlot}
              movingId={moving?.id}
              onDropCell={onDropCell}
              onRenameZone={(zone, name) =>
                updateBoard(board.id, (b) => {
                  const zoneLabels = { ...b.zoneLabels }
                  if (name === null) delete zoneLabels[zone]
                  else zoneLabels[zone] = name
                  return { ...b, zoneLabels }
                })
              }
            />
          </View>
          </View>
        </View>
      </View>

      {showSearch && !editing && <CellSearch lib={lib} voice={settings.voiceSearch} onPick={goToHit} onClose={() => setShowSearch(false)} />}

      {editTarget && (
        <CellEditor
          cell={editTarget.cell}
          isNew={editTarget.isNew}
          onSave={(c) => saveCell(c, editTarget.isNew)}
          onDelete={editTarget.isNew ? undefined : () => deleteCell(editTarget.cell.id)}
          onUploadPhoto={
            cloud.email && cloud.active?.synced && cloud.activeId && !readOnly ? (jpeg) => uploadPhoto(supabase, cloud.activeId!, jpeg) : undefined
          }
          sounds={
            cloud.email && cloud.active?.synced && cloud.activeId && !readOnly
              ? {
                  search: (q) => searchSounds(supabase, q),
                  pick: (r) => copySound(supabase, cloud.activeId!, r),
                  record: (uri) => saveRecording(uri, (data) => uploadSound(supabase, cloud.activeId!, data, 'audio/mp4')),
                }
              : undefined
          }
          onStartMove={editTarget.isNew ? undefined : () => (setMoving({ id: editTarget.cell.id, from: board.id }), setEditTarget(null))}
          onClose={() => setEditTarget(null)}
          onCreateFolder={(name, words, picto, color) => createFolder(editTarget.cell, !editTarget.isNew, name, words, picto, color)}
          suggestions={editTarget.isNew ? folderSuggestions(board, lib) : undefined}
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
      {showCreator && (
        <Creator
          currentBoardName={board.name}
          onReplace={replaceLibrary}
          onAddToCurrent={addToCurrent}
          onAddAsFolder={addAsFolder}
          onClose={() => setShowCreator(false)}
        />
      )}
      {showSettings && (
        <SettingsSheet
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
    </View>
  )
}

function ToolBtn({
  text,
  onPress,
  primary,
  small,
  textSize,
}: {
  text: string
  onPress: () => void
  primary?: boolean
  small?: boolean
  textSize?: number
}) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => [styles.tool, small && styles.toolSmall, primary && styles.toolPrimary, pressed && { opacity: 0.6 }]}
    >
      <Text style={[styles.toolText, primary && { color: 'white' }, textSize ? { fontSize: textSize } : null]}>{text}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  switchTool: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  switchToolText: { fontSize: 15, fontWeight: '600', color: '#2b2f36' },
  app: { flex: 1, backgroundColor: colors.bg },
  center: { alignItems: 'center', justifyContent: 'center', gap: 12 },
  row: { flex: 1, flexDirection: 'row' },
  main: { flex: 1, padding: 10 },
  flex: { flex: 1 },
  useBar: { flexDirection: 'row' },
  navBtn: { backgroundColor: colors.surface, borderWidth: 2, borderColor: colors.line, borderRadius: radius },
  navLabel: { fontSize: 13, fontWeight: '700', color: colors.text, paddingHorizontal: 2 },
  tools: {},
  toolsRow: { flex: 1, flexDirection: 'row' },
  editBar: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  nameInput: { borderWidth: 1, borderColor: colors.line, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6, fontSize: 17, fontWeight: '700', minWidth: 140, backgroundColor: colors.surface },
  count: { fontWeight: '800', fontSize: 16, color: colors.text, minWidth: 18, textAlign: 'center' },
  tool: { paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  toolSmall: { flex: 1, paddingHorizontal: 0, paddingVertical: 0, alignItems: 'center', justifyContent: 'center' },
  toolPrimary: { backgroundColor: colors.accent, borderColor: colors.accent },
  toolText: { fontSize: 15, fontWeight: '600', color: colors.text },
  hintRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6 },
  hint: { flex: 1, color: colors.muted, fontSize: 13 },
  moveTargets: { flexGrow: 0, maxWidth: '50%' },
  notice: { backgroundColor: '#fff4d6', borderColor: '#f0c75e', borderWidth: 1, borderRadius: 10, padding: 8, marginBottom: 6, color: colors.text },
  boardArea: { flex: 1 },
  muted: { color: colors.muted },
})
