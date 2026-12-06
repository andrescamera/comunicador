# Copiar y pegar fichas (funcionalidad #8)

## Objetivo

En el modo edición de la web, el terapeuta puede copiar una o varias fichas (también carpetas enteras) y
pegarlas en casillas vacías de la misma carpeta, de otra carpeta o de otro de sus tableros. Lo pegado es una
copia independiente, el pegado se deshace con ↶ / Ctrl+Z y, si no cabe, se avisa sin pisar nada.

Fuera de alcance: la app de la tablet, pegar en tableros de otras cuentas, copias «enlazadas».

## Cómo lo usa el terapeuta

- **Seleccionar**: en edición, Ctrl/Cmd+clic o Mayús+clic sobre una ficha la marca o desmarca (sin abrir el
  editor). También hay un botón «☐ Seleccionar» en la barra de edición: mientras está activo, cada clic
  marca/desmarca. Al cambiar de carpeta o salir de edición la selección se borra.
- **Copiar**: con fichas marcadas, la franja de ayuda muestra «N fichas seleccionadas · 📋 Copiar · Quitar
  selección». También Ctrl/Cmd+C. En el editor de una ficha hay además «📋 Copiar» (para copiar una sola).
- **Pegar**: mientras haya algo copiado, la barra muestra «📥 Pegar (N)». También Ctrl/Cmd+V.
  - Si las casillas donde estaban las fichas originales están vacías en el destino, se pegan **en la misma
    posición** (útil para la planificación motora: la misma ficha en el mismo sitio en cada carpeta).
  - Si no, se colocan en las casillas vacías por orden (columna a columna, como se llena el tablero),
    respetando la zona de carpetas cuando se edita una carpeta que se abre en ella.
  - Si hay menos casillas vacías que fichas copiadas: aviso «No caben: has copiado N fichas y aquí solo hay
    M casillas vacías» y no se pega nada.
- **Entre tableros**: lo copiado se guarda en la memoria de la página (no en la cuenta): sigue ahí al ir a
  «Mis tableros», abrir otro y volver a editar. Se pierde al recargar o cerrar sesión (privacidad).
- **Deshacer**: el pegado es un único cambio de la biblioteca → ↶ / Ctrl+Z lo deshace entero.

## Enfoque técnico

### `src/lib/clipboard.ts` (lógica pura, con tests)

- `copyCells(lib, boardId, ids) → Clip`: instantánea en el momento de copiar: las fichas (copias profundas) y,
  por cada carpeta, todos los tableros que cuelgan de ella (`boardsInside`, sin el principal ni la «Charla
  rápida»). Guarda también el id de la biblioteca de origen.
- `pasteClip(lib, boardId, clip, opts: { area?: Area | null }) → { lib, placed } | { error: 'no-room', free, needed }`:
  - Ids nuevos para cada ficha y cada tablero copiado en **cada** pegado (pegar dos veces = dos copias
    independientes); los `target` de las carpetas se reasignan a los tableros nuevos.
  - Los tableros copiados se ajustan a la cuadrícula del tablero destino con `fitBoard` (si vienen de otra
    biblioteca con otro tamaño, no hacen crecer todo el tablero). El `inZone` se quita para que
    `normalizeLibrary` los vuelva a colocar en la zona de carpetas del destino.
  - Se quita `expansion` si el destino no es el tablero principal (como ya hace mover).
  - Colocación: misma posición si todas están libres (y dentro de la zona permitida); si no, casillas
    vacías en orden; si no caben, error sin cambios.
- `clipMedia(clip)`: rutas de fotos y sonidos usados por lo copiado (para copiarlos entre bibliotecas).

### Fotos y sonidos entre tableros distintos

Las fotos y sonidos se guardan por tablero (`<tablero>/<archivo>`) y sus permisos van por tablero: si se pega
en otro tablero (compartido con otra familia, por ejemplo) con la ruta original, quien solo tiene acceso al
destino no los vería, y se perderían si se borra el tablero de origen. Al pegar en **otra** biblioteca, antes
de aplicar el cambio se copian los archivos con `storage.copy` a `<destino>/<id nuevo>` y se reescriben las
rutas. Si alguno falla (sin conexión…), se conserva la ruta original y se avisa. En la misma biblioteca no se
copian (se comparten, igual que hoy al mover).

### UI (`App.tsx`, `BoardGrid.tsx`, `CellEditor.tsx`)

- Estado nuevo en `App`: `selected: Set<string>`, `selecting: boolean`, `clip: Clip | null`.
- `BoardGrid`: prop `selectedIds` y `onToggleSelect`; en edición, clic con modificador (o en modo
  seleccionar) llama a `onToggleSelect` en vez de `onEdit`. Reutiliza el estilo `.cell-selected`.
- Atajos Ctrl/Cmd+C / V solo en edición y fuera de campos de texto (como el Ctrl+Z actual).
- `CellEditor`: botón opcional «📋 Copiar».

## Archivos que cambian

- `src/lib/clipboard.ts` (nuevo) y `src/lib/clipboard.test.ts` (nuevo)
- `src/lib/photos.ts` (función `copyMediaFile` con `storage.copy`)
- `src/App.tsx`, `src/components/BoardGrid.tsx`, `src/components/CellEditor.tsx`, `src/styles.css` (pocos estilos)

No hay cambios en la base de datos ni en la tablet.

## Pasos

1. Lógica de copiar/pegar con tests (`clipboard.ts`).
2. Selección de fichas en edición (modificadores + modo «Seleccionar»).
3. Copiar / pegar en la UI: botones, atajos, avisos, deshacer.
4. Copia de fotos y sonidos al pegar en otra biblioteca.
5. Tests, typecheck (`npm run build`) y revisión.

## Cómo se prueba

- Tests unitarios: copia profunda de carpetas con subcarpetas (ids nuevos, targets reasignados, independencia),
  pegado en la misma posición, pegado en huecos, aviso si no caben, zona de carpetas, `expansion` fuera del
  principal, tableros de otro tamaño.
- A mano (tarea manual): copiar fichas y una carpeta, pegarlas en otra carpeta y en otro tablero, cambiar la
  copia y ver que el original no cambia, deshacer, y el aviso cuando no caben. Con una ficha con foto pegada
  en otro tablero.

## Riesgos

- Copiar a otra biblioteca con fotos: depende de la red; si falla se avisa y la ficha queda con la ruta
  original (se ve mientras el usuario tenga acceso al tablero de origen).
- Ctrl+C/V no debe interferir con copiar texto: solo actúan si hay fichas seleccionadas / algo copiado y el foco
  no está en un campo de texto.
- El portapapeles es de la página, no del sistema: no se puede pegar entre pestañas. Suficiente para el alcance.
