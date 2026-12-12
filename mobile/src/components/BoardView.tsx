import { useMemo, useRef, useState } from 'react'
import { type GestureResponderEvent, type GestureResponderHandlers, StyleSheet, Text, TextInput, View } from 'react-native'
import { type Area, type Board, type Category, groupAt, type Group, insideArea, type Cell, CATEGORY_COLORS, type Zone, ZONE_LABELS, ZONE_ORDER } from '../shared'
import { useTapSurface } from '../tap'
import { colors } from '../theme'
import { CellView } from './CellView'

const ZONE_TINT: Record<Zone, Category> = { A: 'pronoun', B: 'verb', C: 'adjective', D: 'noun', E: 'social' }

interface Props {
  board: Board
  editing: boolean
  /** Uso: celda pulsada */
  onTapCell: (cell: Cell) => void
  /** Edición: casilla pulsada (con o sin celda) */
  onTapSlot?: (row: number, col: number, cell: Cell | undefined) => void
  movingId?: string | null
  /** Edición: ficha arrastrada y soltada en otra casilla del mismo tablero (si está ocupada, se intercambian) */
  onDropCell?: (cellId: string, row: number, col: number) => void
  onRenameZone?: (zone: Zone, name: string | null) => void
  gap?: number
  /** Texto que se ve en una celda, si no es su etiqueta (verbos conjugados) */
  labelFor?: (cell: Cell) => string | null
  /** Modo predictivo: fichas atenuadas (no encajan ahora; siguen en su sitio y se pueden tocar) */
  dimFor?: (cell: Cell) => boolean
  /** Edición de una carpeta que se abre en la zona de carpetas: solo se puede colocar ahí */
  activeArea?: Area | null
  /** Grupos con los que se colorean las carpetas y las casillas vacías */
  groups?: Group[]
  /** La carpeta abierta (p. ej. el «más» que se está ampliando): se resalta */
  openId?: string
  /** La ficha que se acaba de buscar (🔍): parpadea un momento */
  foundId?: string | null
}

/** Distancia que tiene que recorrer el dedo sobre una ficha para empezar a arrastrarla */
const DRAG_START_PX = 10

interface DragGesture {
  key: string
  cell?: Cell
  x0: number
  y0: number
  /** pageX − locationX al empezar: así las coordenadas siguen siendo relativas a la superficie */
  offX: number
  offY: number
  dragging: boolean
}

export function BoardView({ board, editing, onTapCell, onTapSlot, movingId, onDropCell, onRenameZone, gap = 8, labelFor, dimFor, activeArea, groups = [], openId, foundId }: Props) {
  const [dims, setDims] = useState({ w: 0, h: 0 })
  const [pressedKey, setPressedKey] = useState<string | null>(null)
  const [firedKey, setFiredKey] = useState<string | null>(null)
  const firedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  // Cuadrícula que ocupa todo el espacio disponible (100 % de ancho y alto)
  const cw = Math.max(0, (dims.w - gap * (board.cols - 1)) / board.cols)
  const ch = Math.max(0, (dims.h - gap * (board.rows - 1)) / board.rows)
  const ox = 0
  const oy = 0
  const byPos = useMemo(() => new Map(board.cells.map((c) => [`${c.row},${c.col}`, c])), [board.cells])

  /** Casilla bajo el dedo, calculada con la geometría (sin buscar vistas): rápido y exacto. */
  const slotAt = (px: number, py: number): { row: number; col: number } | null => {
    if (cw <= 0 || ch <= 0) return null
    const x = px - ox
    const y = py - oy
    const col = Math.floor(x / (cw + gap))
    const row = Math.floor(y / (ch + gap))
    if (col < 0 || row < 0 || col >= board.cols || row >= board.rows) return null
    // En el hueco entre celdas no hay objetivo
    if (x - col * (cw + gap) > cw || y - row * (ch + gap) > ch) return null
    return { row, col }
  }

  const tapHandlers = useTapSurface<string>({
    guard: !editing,
    hitTest: (x, y) => {
      const s = slotAt(x, y)
      if (!s) return null
      if (editing) return `${s.row},${s.col}`
      const cell = byPos.get(`${s.row},${s.col}`)
      return cell && !cell.hidden ? cell.id : null
    },
    label: (key) => (editing ? key : (board.cells.find((c) => c.id === key)?.label ?? key)),
    onPressChange: setPressedKey,
    onFired: (key) => {
      setFiredKey(key)
      clearTimeout(firedTimer.current)
      firedTimer.current = setTimeout(() => setFiredKey(null), 300)
    },
    onTap: (key) => {
      if (editing) {
        const [row, col] = key.split(',').map(Number)
        onTapSlot?.(row, col, byPos.get(key))
        return
      }
      const cell = board.cells.find((c) => c.id === key)
      if (cell) onTapCell(cell)
    },
  })

  const pos = (row: number, col: number) => ({ left: ox + col * (cw + gap), top: oy + row * (ch + gap) })

  // ---------- Edición: tocar para editar, arrastrar una ficha para cambiarla de casilla ----------
  const [drag, setDrag] = useState<{ id: string; left: number; top: number; over: { row: number; col: number } | null } | null>(null)
  const dg = useRef<DragGesture | null>(null)
  const local = (e: GestureResponderEvent, d: DragGesture) => ({ x: e.nativeEvent.pageX - d.offX, y: e.nativeEvent.pageY - d.offY })
  const dragView = (d: DragGesture, x: number, y: number) => {
    const { left, top } = pos(d.cell!.row, d.cell!.col)
    // La ficha sigue al dedo manteniendo el punto por el que se cogió
    return { id: d.cell!.id, left: left + x - d.x0, top: top + y - d.y0, over: slotAt(x, y) }
  }
  const stopDrag = () => {
    dg.current = null
    setPressedKey(null)
    setDrag(null)
  }
  const editHandlers: GestureResponderHandlers = {
    onStartShouldSetResponder: () => true,
    onMoveShouldSetResponder: () => false,
    onResponderTerminationRequest: () => false,
    onResponderGrant: (e) => {
      const { locationX, locationY, pageX, pageY, touches } = e.nativeEvent
      const s = slotAt(locationX, locationY)
      if (!s || touches.length > 1) return void (dg.current = null)
      const key = `${s.row},${s.col}`
      dg.current = { key, cell: byPos.get(key), x0: locationX, y0: locationY, offX: pageX - locationX, offY: pageY - locationY, dragging: false }
      setPressedKey(key)
    },
    onResponderMove: (e) => {
      const d = dg.current
      if (!d) return
      if (e.nativeEvent.touches.length > 1) return stopDrag()
      const { x, y } = local(e, d)
      if (!d.dragging) {
        if (Math.hypot(x - d.x0, y - d.y0) < DRAG_START_PX) return
        if (!d.cell || !onDropCell) return stopDrag() // casilla vacía: no hay nada que arrastrar
        d.dragging = true
        setPressedKey(null)
      }
      setDrag(dragView(d, x, y))
    },
    onResponderRelease: (e) => {
      const d = dg.current
      if (!d) return stopDrag()
      const { x, y } = local(e, d)
      const s = slotAt(x, y)
      stopDrag()
      if (d.dragging) {
        if (s && d.cell && (s.row !== d.cell.row || s.col !== d.cell.col)) onDropCell?.(d.cell.id, s.row, s.col)
      } else if (s && `${s.row},${s.col}` === d.key) {
        onTapSlot?.(s.row, s.col, d.cell)
      }
    },
    onResponderTerminate: stopDrag,
  }
  const handlers = editing ? editHandlers : tapHandlers
  const draggedCell = drag ? board.cells.find((c) => c.id === drag.id) : undefined
  const overKey = drag?.over ? `${drag.over.row},${drag.over.col}` : null
  const visible = editing ? board.cells : board.cells.filter((c) => !c.hidden)

  const empties: { row: number; col: number }[] = []
  if (editing) {
    for (let r = 0; r < board.rows; r++)
      for (let c = 0; c < board.cols; c++) if (!byPos.has(`${r},${c}`)) empties.push({ row: r, col: c })
  }
  const zoneAt = (col: number) => ZONE_ORDER.find((z) => board.zones[z][0] <= col && col <= board.zones[z][1])

  return (
    <View style={styles.wrap}>
      {editing && dims.w > 0 && !board.groups && (
        <View style={styles.headerRow}>
          {ZONE_ORDER.filter((z) => board.zones[z][1] >= board.zones[z][0]).map((z) => {
            const [s, e] = board.zones[z]
            const left = ox + s * (cw + gap)
            const width = (e - s + 1) * cw + (e - s) * gap
            return (
              <TextInput
                key={z}
                style={[styles.zoneName, { left, width, borderBottomColor: CATEGORY_COLORS[ZONE_TINT[z]].border }]}
                value={board.zoneLabels?.[z] ?? ZONE_LABELS[z]}
                placeholder={ZONE_LABELS[z]}
                onChangeText={(t) => onRenameZone?.(z, t)}
                onEndEditing={(e) => !e.nativeEvent.text.trim() && onRenameZone?.(z, null)}
                editable={!!onRenameZone}
                numberOfLines={1}
              />
            )
          })}
        </View>
      )}
      <View style={styles.surface} onLayout={(e) => setDims({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })} {...handlers}>
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {dims.w > 0 &&
            visible.map((cell) => {
              const key = editing ? `${cell.row},${cell.col}` : cell.id
              return (
                <CellView
                  key={cell.id}
                  cell={cell}
                  {...pos(cell.row, cell.col)}
                  width={cw}
                  height={ch}
                  pressed={pressedKey === key || (editing && overKey === key && drag?.id !== cell.id)}
                  fired={firedKey === key}
                  found={!!foundId && cell.id === foundId}
                  editing={editing}
                  selected={movingId === cell.id || cell.id === openId}
                  displayLabel={editing ? undefined : (labelFor?.(cell) ?? undefined)}
                  dimmed={editing ? drag?.id === cell.id : !!dimFor?.(cell)}
                  groupColor={groupAt(groups, cell.row, cell.col)?.color}
                />
              )
            })}
          {dims.w > 0 &&
            empties.map(({ row, col }) => {
              const z = zoneAt(col)
              const g = board.groups ? groupAt(board.groups, row, col) : undefined
              const tint = board.groups ? (g?.color ? CATEGORY_COLORS[g.color] : undefined) : z ? CATEGORY_COLORS[ZONE_TINT[z]] : undefined
              const key = `${row},${col}`
              if (activeArea && !insideArea(activeArea, row, col))
                return <View key={key} style={[styles.off, { ...pos(row, col), width: cw, height: ch }]} />
              return (
                <View
                  key={key}
                  style={[
                    styles.empty,
                    { ...pos(row, col), width: cw, height: ch, backgroundColor: tint?.bg, borderColor: tint?.border },
                    (movingId || drag || pressedKey === key) && styles.emptyActive,
                    overKey === key && styles.emptyOver,
                  ]}
                >
                  {onTapSlot && <Text style={styles.plus}>+</Text>}
                </View>
              )
            })}
          {draggedCell && drag && (
            // La ficha que se arrastra, por encima de todo
            <View style={[StyleSheet.absoluteFill, styles.dragLayer]}>
              <CellView
                cell={draggedCell}
                left={drag.left}
                top={drag.top}
                width={cw}
                height={ch}
                pressed={false}
                fired={false}
                editing
                selected
              />
            </View>
          )}
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  headerRow: { height: 30, marginBottom: 4 },
  zoneName: {
    position: 'absolute',
    top: 0,
    height: 28,
    borderBottomWidth: 3,
    fontSize: 12,
    fontWeight: '700',
    color: colors.muted,
    paddingHorizontal: 2,
    paddingVertical: 0,
  },
  surface: { flex: 1 },
  empty: {
    position: 'absolute',
    borderWidth: 2,
    borderStyle: 'dashed',
    borderRadius: 14,
    opacity: 0.45,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyActive: { opacity: 0.85 },
  emptyOver: { opacity: 1, borderStyle: 'solid', borderColor: colors.accent, borderWidth: 3 },
  dragLayer: { zIndex: 10, elevation: 10, opacity: 0.9 },
  off: { position: 'absolute', borderRadius: 14, backgroundColor: colors.muted, opacity: 0.08 },
  plus: { fontSize: 26, color: colors.muted },
})
