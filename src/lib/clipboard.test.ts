import { describe, expect, it } from 'vitest'
import { clipMedia, copyCells, pasteClip } from './clipboard'
import { layoutCells } from './layout'
import type { Board, Cell } from './types'

const zones = layoutCells([], { rows: 3, cols: 4 }).zones
const cell = (id: string, row: number, col: number, extra: Partial<Cell> = {}): Cell => ({ id, kind: 'word', label: id, category: 'noun', row, col, ...extra })
const board = (id: string, cells: Cell[], size = { rows: 3, cols: 4 }): Board => ({ id, name: id, ...size, zones, cells })

// principal: agua, pan y la carpeta «comida» (→ sub, que tiene una subcarpeta «fruta» → sub2)
const makeLib = (): { rootId: string; boards: Record<string, Board> } => ({
  rootId: 'root',
  boards: {
    root: board('root', [
      cell('agua', 0, 0),
      cell('pan', 1, 0, { photo: 'L1/foto-pan.jpg' }),
      cell('comida', 0, 3, { kind: 'folder', target: 'sub', expansion: { r0: 0, c0: 1, r1: 2, c1: 2 } }),
    ]),
    sub: board('sub', [cell('arroz', 0, 0), cell('fruta', 0, 1, { kind: 'folder', target: 'sub2' })], { rows: 3, cols: 4 }),
    sub2: board('sub2', [cell('manzana', 0, 0, { sound: 'L1/sonido-manzana.mp3' })]),
    other: board('other', [cell('x', 0, 0)]),
  },
})

describe('copiar y pegar fichas', () => {
  it('copia una carpeta con todo lo que cuelga de ella', () => {
    const lib = makeLib()
    const clip = copyCells(lib, 'L1', 'root', ['comida'])!
    expect(clip.cells.map((c) => c.id)).toEqual(['comida'])
    expect(Object.keys(clip.boards).sort()).toEqual(['sub', 'sub2'])
    expect(clipMedia(clip)).toEqual({ photos: [], sounds: ['L1/sonido-manzana.mp3'] })
  })

  it('pega una carpeta como copia independiente (también sus subcarpetas)', () => {
    const lib = makeLib()
    const clip = copyCells(lib, 'L1', 'root', ['agua', 'comida'])!
    const r = pasteClip(lib, 'other', clip)
    if (!r.ok) throw new Error('no cabe')
    const pasted = r.lib.boards.other.cells.filter((c) => r.placed.includes(c.id))
    // «agua» estaba en (0,0), ocupada en «other» por «x»: no todas caben en su sitio → huecos por columnas
    expect(pasted.map((c) => [c.label, c.row, c.col])).toEqual([
      ['agua', 1, 0],
      ['comida', 2, 0],
    ])
    // La carpeta apunta a una copia nueva, con su subcarpeta también copiada
    const folder = pasted.find((c) => c.label === 'comida')!
    expect(folder.target).not.toBe('sub')
    const sub = r.lib.boards[folder.target!]
    expect(sub.cells.map((c) => c.label).sort()).toEqual(['arroz', 'fruta'])
    const fruta = sub.cells.find((c) => c.label === 'fruta')!
    expect(fruta.target).not.toBe('sub2')
    expect(r.lib.boards[fruta.target!].cells[0].label).toBe('manzana')
    // Ids nuevos para todo y el original intacto
    expect(sub.cells.every((c) => !['arroz', 'fruta'].includes(c.id))).toBe(true)
    expect(r.lib.boards.sub).toBe(lib.boards.sub)
    // La zona de ampliación solo vale en el principal
    expect(folder.expansion).toBeUndefined()
  })

  it('conserva la zona de ampliación en el principal salvo que se pida lo contrario', () => {
    const lib = makeLib()
    const clip = copyCells(lib, 'L1', 'root', ['comida'])!
    const same = pasteClip(lib, 'root', clip)
    const other = pasteClip(lib, 'root', clip, { keepExpansion: false })
    if (!same.ok || !other.ok) throw new Error('no cabe')
    expect(same.lib.boards.root.cells.find((c) => c.id === same.placed[0])!.expansion).toEqual({ r0: 0, c0: 1, r1: 2, c1: 2 })
    expect(other.lib.boards.root.cells.find((c) => c.id === other.placed[0])!.expansion).toBeUndefined()
  })

  it('conserva la posición cuando las casillas están libres', () => {
    const lib = makeLib()
    const clip = copyCells(lib, 'L1', 'root', ['pan', 'comida'])!
    const r = pasteClip(lib, 'other', clip)
    if (!r.ok) throw new Error('no cabe')
    const pasted = r.lib.boards.other.cells.filter((c) => r.placed.includes(c.id))
    expect(pasted.map((c) => [c.label, c.row, c.col])).toEqual([
      ['pan', 1, 0],
      ['comida', 0, 3],
    ])
  })

  it('si la posición está ocupada, pega en los huecos por columnas', () => {
    const lib = makeLib()
    const clip = copyCells(lib, 'L1', 'root', ['agua', 'pan'])!
    const r = pasteClip(lib, 'root', clip) // en el mismo tablero: sus sitios están ocupados
    if (!r.ok) throw new Error('no cabe')
    const pasted = r.lib.boards.root.cells.filter((c) => r.placed.includes(c.id))
    expect(pasted.map((c) => [c.label, c.row, c.col])).toEqual([
      ['agua', 2, 0],
      ['pan', 0, 1],
    ])
    expect(pasted.every((c) => c.id !== 'agua' && c.id !== 'pan')).toBe(true)
  })

  it('pegar dos veces da dos copias distintas', () => {
    const lib = makeLib()
    const clip = copyCells(lib, 'L1', 'root', ['comida'])!
    const a = pasteClip(lib, 'other', clip)
    if (!a.ok) throw new Error('no cabe')
    const b = pasteClip(a.lib, 'other', clip)
    if (!b.ok) throw new Error('no cabe')
    const folders = b.lib.boards.other.cells.filter((c) => c.kind === 'folder')
    expect(folders).toHaveLength(2)
    expect(folders[0].target).not.toBe(folders[1].target)
  })

  it('avisa si no caben y no cambia nada', () => {
    const lib = makeLib()
    const clip = copyCells(lib, 'L1', 'root', ['agua', 'pan', 'comida'])!
    const r = pasteClip(lib, 'other', clip, { area: { r0: 0, c0: 0, r1: 1, c1: 0 } }) // 2 casillas, una ocupada
    expect(r).toEqual({ ok: false, free: 1, needed: 3 })
  })

  it('solo pega dentro de la zona permitida', () => {
    const lib = makeLib()
    const clip = copyCells(lib, 'L1', 'root', ['pan'])!
    const r = pasteClip(lib, 'other', clip, { area: { r0: 0, c0: 2, r1: 2, c1: 3 } })
    if (!r.ok) throw new Error('no cabe')
    const pasted = r.lib.boards.other.cells.find((c) => c.id === r.placed[0])!
    expect([pasted.row, pasted.col]).toEqual([0, 2])
  })

  it('cambia las rutas de fotos y sonidos copiados a otra biblioteca', () => {
    const lib = makeLib()
    const clip = copyCells(lib, 'L1', 'root', ['pan', 'comida'])!
    const media = new Map([
      ['L1/foto-pan.jpg', 'L2/foto-nueva.jpg'],
      ['L1/sonido-manzana.mp3', 'L2/sonido-nuevo.mp3'],
    ])
    const r = pasteClip(lib, 'other', clip, { media })
    if (!r.ok) throw new Error('no cabe')
    const all = Object.values(r.lib.boards).flatMap((b) => b.cells)
    expect(all.filter((c) => r.placed.includes(c.id)).find((c) => c.label === 'pan')!.photo).toBe('L2/foto-nueva.jpg')
    expect(all.filter((c) => c.label === 'manzana').map((c) => c.sound).sort()).toEqual(['L1/sonido-manzana.mp3', 'L2/sonido-nuevo.mp3'])
  })

  it('ajusta las carpetas copiadas a la cuadrícula del destino', () => {
    const lib = makeLib()
    lib.boards.sub = board('sub', [cell('arroz', 4, 5)], { rows: 5, cols: 6 }) // venía de un tablero más grande
    const clip = copyCells(lib, 'L1', 'root', ['comida'])!
    const r = pasteClip(lib, 'other', clip)
    if (!r.ok) throw new Error('no cabe')
    const folder = r.lib.boards.other.cells.find((c) => c.id === r.placed[0])!
    const sub = r.lib.boards[folder.target!]
    expect([sub.rows, sub.cols]).toEqual([3, 4])
    expect(sub.cells.every((c) => c.row < 3 && c.col < 4)).toBe(true)
  })
})
