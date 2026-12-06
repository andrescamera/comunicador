import { type Area, boardsInside, fillOrder, fitBoard } from './layout'
import type { Board, Cell } from './types'
import { uid } from './types'

/**
 * Copiar y pegar fichas en la web (modo edición). Lo copiado es una instantánea: las fichas y, de cada
 * carpeta, todos los tableros que cuelgan de ella. Cada pegado crea copias nuevas e independientes
 * (ids nuevos), así que cambiar lo pegado no cambia el original ni otros pegados.
 */
export interface Clip {
  libraryId: string | null // biblioteca de la que se copió (para saber si hay que copiar fotos y sonidos)
  cells: Cell[]
  boards: Record<string, Board> // contenido de las carpetas copiadas (con sus ids originales)
}

type Lib = { rootId: string; boards: Record<string, Board> }

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T

/** Copia las fichas `ids` del tablero `boardId` (en el orden en que se ven: por columnas) */
export function copyCells(lib: Lib, libraryId: string | null, boardId: string, ids: Iterable<string>): Clip | null {
  const board = lib.boards[boardId]
  if (!board) return null
  const want = new Set(ids)
  const cells = board.cells.filter((c) => want.has(c.id)).sort((a, b) => a.col - b.col || a.row - b.row)
  if (!cells.length) return null
  const skip = new Set([lib.rootId, lib.boards[lib.rootId]?.quickChat].filter(Boolean) as string[])
  const boards: Record<string, Board> = {}
  for (const c of cells)
    if (c.kind === 'folder' && c.target)
      for (const id of boardsInside(lib, c.target)) if (!skip.has(id)) boards[id] = clone(lib.boards[id])
  return { libraryId, cells: clone(cells), boards }
}

/** Rutas de fotos y sonidos que usa lo copiado (fichas y contenido de las carpetas) */
export function clipMedia(clip: Clip): { photos: string[]; sounds: string[] } {
  const all = [...clip.cells, ...Object.values(clip.boards).flatMap((b) => b.cells)]
  return {
    photos: [...new Set(all.flatMap((c) => (c.photo ? [c.photo] : [])))],
    sounds: [...new Set(all.flatMap((c) => (c.sound ? [c.sound] : [])))],
  }
}

export type PasteResult<L extends Lib> =
  | { ok: true; lib: L; placed: string[] } // ids nuevos de las fichas pegadas en el tablero
  | { ok: false; free: number; needed: number } // no caben: no se cambia nada

/**
 * Pega lo copiado en las casillas vacías de `boardId`. Si las casillas donde estaban las fichas están
 * libres, en la misma posición (planificación motora); si no, en las vacías por orden (columna a
 * columna). `area`: solo se puede pegar dentro (carpeta que se edita en la zona de carpetas).
 * `media`: rutas de fotos/sonidos que cambian (copiadas a otra biblioteca).
 * `keepExpansion`: conservar la zona de ampliación de un «más» pegado en el principal (solo tiene sentido
 * en la misma biblioteca: en otra, esa zona puede no existir).
 */
export function pasteClip<L extends Lib>(
  lib: L,
  boardId: string,
  clip: Clip,
  opts: { area?: Area | null; media?: Map<string, string>; keepExpansion?: boolean } = {},
): PasteResult<L> {
  const board = lib.boards[boardId]
  if (!board || !clip.cells.length) return { ok: false, free: 0, needed: clip.cells.length }
  const area = opts.area ?? { r0: 0, c0: 0, r1: board.rows - 1, c1: board.cols - 1 }
  const taken = new Set(board.cells.map((c) => `${c.row},${c.col}`))
  const allowed = (row: number, col: number) =>
    row >= area.r0 && row <= area.r1 && col >= area.c0 && col <= area.c1 && row < board.rows && col < board.cols
  const free = fillOrder(area).filter((s) => allowed(s.row, s.col) && !taken.has(`${s.row},${s.col}`))
  const needed = clip.cells.length
  if (free.length < needed) return { ok: false, free: free.length, needed }

  const samePlace = clip.cells.every((c) => allowed(c.row, c.col) && !taken.has(`${c.row},${c.col}`))
  const slots = samePlace ? clip.cells.map((c) => ({ row: c.row, col: c.col })) : free.slice(0, needed)

  // Ids nuevos para los tableros copiados; las carpetas apuntan a sus copias
  const boardIds = new Map(Object.keys(clip.boards).map((id) => [id, uid('b')]))
  const media = opts.media
  const fresh = (c: Cell): Cell => {
    const n: Cell = { ...clone(c), id: uid('c') }
    if (n.kind === 'folder' && n.target && boardIds.has(n.target)) n.target = boardIds.get(n.target)
    if (media && n.photo && media.has(n.photo)) n.photo = media.get(n.photo)
    if (media && n.sound && media.has(n.sound)) n.sound = media.get(n.sound)
    return n
  }
  const root = lib.boards[lib.rootId] ?? board
  const copies: Record<string, Board> = {}
  for (const [oldId, b] of Object.entries(clip.boards)) {
    // Con la cuadrícula del destino (pueden venir de otro tablero con otro tamaño). Se conserva `inZone`:
    // así, en la zona de carpetas del destino, cada ficha sigue en su sitio y solo se recolocan las de fuera
    const copy: Board = { ...b, id: boardIds.get(oldId)!, cells: b.cells.map(fresh) }
    copies[copy.id] = fitBoard(copy, root.rows, root.cols)
  }
  const placed = clip.cells.map((c, i) => {
    const n = { ...fresh(c), ...slots[i] }
    if (boardId !== lib.rootId || opts.keepExpansion === false) delete n.expansion // zona de ampliación: solo en el principal
    return n
  })
  return {
    ok: true,
    placed: placed.map((c) => c.id),
    lib: { ...lib, boards: { ...lib.boards, ...copies, [boardId]: { ...board, cells: [...board.cells, ...placed] } } },
  }
}
