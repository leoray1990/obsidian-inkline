import type { EditorView } from '@codemirror/view';
import type { Cell } from './model';

// The table has its own CodeMirror instance. Its keystrokes and selection
// must never be interpreted against the offsets of the surrounding note.
export const tableRoot = '.cm-table-widget,.ggt-lp,table.table-editor';
const nativeControls = [
  '.inkline-section',
  tableRoot,
  'table',
  '.table-wrapper',
  '.table-col-btn',
  '.table-row-btn',
  '.table-col-drag-handle',
  '.table-row-drag-handle',
  '.cm-gutters',
  '.md-dragger-handle',
  '.md-dragger-gutter',
  '.cm-formatting-list',
  '.list-bullet',
  '.list-number',
  '.task-list-label',
  '.task-list-item-checkbox',
  '.collapse-indicator',
  '.metadata-container',
  '.siyuan-code-header',
  '.code-block-flair',
  '.callout-fold',
  'button',
  'input',
  'textarea',
  'select',
  'audio',
  'video',
  'iframe',
  '[role=button]',
  '.edit-block-button',
  '.embed-action',
  '.markdown-embed-link',
  '.image-resize-corner',
  '[data-ignore-swipe]',
  '[class*="resize-handle"]',
  '[class*="resize-grip"]',
  '[class*="drag-handle"]',
].join(',');
export function belongsToHost(view: EditorView, target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return (
    !el?.closest ||
    !view.contentDOM.contains(el) ||
    el.closest('.cm-editor') !== view.dom ||
    !!el.closest(nativeControls)
  );
}
export function pinnedCell(el: Element): Cell | undefined {
  const cell = el.closest<HTMLTableCellElement>('td,th'),
    row = cell?.closest('tr');
  if (!cell || !row || cell.rowSpan !== 1 || cell.colSpan !== 1) return;
  if (cell.matches('.ggt-cell[data-r][data-c]'))
    return { row: Number(cell.dataset.r), col: Number(cell.dataset.c) };
  return { row: row.rowIndex, col: cell.cellIndex };
}

/** A handle or drag selects real cells. When typing, Obsidian instead
 * mounts a nested editor without setting is-selected on its cell. */
export function selectedCells(table: HTMLTableElement, tapped?: HTMLElement | null, position?: Cell) {
  const cells: Cell[] = [];
  const selected = table.querySelectorAll<HTMLElement>(
    'td.is-selected,th.is-selected,td[aria-selected=true],th[aria-selected=true]',
  );
  let first: HTMLElement | undefined;
  for (const cell of selected) {
    if (cell.closest('table') !== table) continue;
    const pos = pinnedCell(cell);
    if (!pos) return;
    first ??= cell;
    cells.push(pos);
  }
  if (first) return { cells, first };
  // Obsidian may pad the Markdown columns on first click, replacing the
  // table rows. Accept the new editor only at the original tap coordinates.
  if (position && tapped && tapped.closest('table') !== table) {
    const active = table.querySelector('.table-cell-wrapper .cm-editor')?.closest<HTMLElement>('td,th');
    if (!active || active.closest('table') !== table) return;
    const pos = pinnedCell(active);
    if (pos && pos.row === position.row && pos.col === position.col)
      return { cells: [pos], first: active };
    return;
  }
  if (tapped?.closest('table') === table) {
    const pos = pinnedCell(tapped);
    if (pos) return { cells: [pos], first: tapped };
  }
}
