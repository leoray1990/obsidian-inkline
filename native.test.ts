import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectedCells } from './native';

/** Only the browser's table coordinates and explicit selection are relevant.
 * A tap can leave the selection empty when a nested editor takes focus. */
function fixture() {
  const selected: HTMLElement[] = [];
  const table = { querySelectorAll: () => selected } as unknown as HTMLTableElement;
  function cell(row: number, col: number, rowSpan = 1) {
    const node = {
      cellIndex: col,
      rowSpan,
      colSpan: 1,
      matches: () => false,
      closest: (tag: string) =>
        tag === 'table' ? table : tag === 'tr' ? { rowIndex: row } : tag === 'td,th' ? node : null,
    };
    return node as unknown as HTMLElement;
  }
  return { table, selected, cell };
}

test('single cell tools follow the tap or native selection, never a stale caret', () => {
  const { table, selected, cell } = fixture();
  const tapped = cell(2, 0);
  assert.equal(selectedCells(table), undefined);
  assert.deepEqual(selectedCells(table, tapped), { cells: [{ row: 2, col: 0 }], first: tapped });
  selected.push(cell(0, 0));
  assert.deepEqual(selectedCells(table, tapped), { cells: [{ row: 0, col: 0 }], first: selected[0] });
});

test('native row and column handles retain the header and exact document order', () => {
  const { table, selected, cell } = fixture();
  selected.push(cell(0, 1), cell(1, 1), cell(2, 1));
  assert.deepEqual(selectedCells(table)?.cells, [
    { row: 0, col: 1 }, { row: 1, col: 1 }, { row: 2, col: 1 },
  ]);
  selected.splice(0, selected.length, cell(2, 0), cell(2, 1));
  assert.deepEqual(selectedCells(table)?.cells, [{ row: 2, col: 0 }, { row: 2, col: 1 }]);
});

test('nested and merged cells cannot redirect a table action', () => {
  const { table, selected, cell } = fixture();
  const nested = fixture().cell(1, 1);
  assert.equal(selectedCells(table, nested), undefined);
  selected.push(nested, cell(0, 1));
  assert.deepEqual(selectedCells(table)?.cells, [{ row: 0, col: 1 }]);
  selected.push(cell(1, 1, 2));
  assert.equal(selectedCells(table, cell(0, 1)), undefined);
});

test('after first-click padding, accept only the matching replacement editor', () => {
  const { table, cell } = fixture();
  const detached = fixture().cell(2, 1);
  const active = cell(2, 1);
  table.querySelector = (() => active) as typeof table.querySelector;
  assert.deepEqual(selectedCells(table, detached, { row: 2, col: 1 }), {
    cells: [{ row: 2, col: 1 }], first: active,
  });
  assert.equal(selectedCells(table, detached, { row: 2, col: 0 }), undefined);
  table.querySelector = (() => null) as typeof table.querySelector;
  assert.equal(selectedCells(table, detached, { row: 2, col: 1 }), undefined);
});
