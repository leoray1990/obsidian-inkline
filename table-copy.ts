import { readTable } from './edits';
import type { Cell, Token } from './model';
import { visibleText } from './section-text';

export type TableFormat = 'Markdown' | 'TSV' | 'CSV';
type Grid = ReturnType<typeof readTable>;

// Tokens belong to one immutable editor snapshot. Repeated taps on the
// same table reuse its offsets. No export strings are built until a click.
const grids = new WeakMap<Token, Grid>();
export function tableGrid(source: string, table: Token) {
  let grid = grids.get(table);
  if (!grid) {
    grid = readTable(source, table);
    grids.set(table, grid);
  }
  return grid;
}

function delimited(value: string, delimiter: string) {
  return value.includes(delimiter) || /["\r\n]/.test(value)
    ? '"' + value.replace(/"/g, '""') + '"'
    : value;
}

/** Native coordinates include the header, but never the Markdown separator.
 * No selection means the entire table. Keep holes in sparse selections blank. */
export function tableText(
  source: string,
  tokens: Token[],
  table: Token,
  format: TableFormat | 'text',
  cells?: Cell[],
): string {
  if (table.kind !== 'table') throw Error('请选择表格。');
  const { rows, offsets, width, height, standalone } = tableGrid(source, table);
  if (!cells && format === 'Markdown') return standalone?.join('\n') ?? source.slice(table.from, table.to);
  let top = 0, bottom = height - 1, left = 0, right = width - 1;
  let selected: Set<number> | undefined;
  if (cells) {
    if (!cells.length) throw Error('请先选择单元格。');
    top = height;
    left = width;
    bottom = right = 0;
    selected = new Set();
    for (const { row, col } of cells) {
      if (!Number.isInteger(row) || row < 0 || row >= height ||
          !Number.isInteger(col) || col < 0 || col >= width)
        throw Error('表格选区已改变，请重新选择。');
      selected.add(row * width + col);
      top = Math.min(top, row);
      bottom = Math.max(bottom, row);
      left = Math.min(left, col);
      right = Math.max(right, col);
    }
  }
  if (format === 'text' && selected?.size !== 1) throw Error('请选择一个单元格。');

  const markdown = format === 'Markdown';
  const delimiter = format === 'CSV' ? ',' : '\t';
  const lines: string[] = [];
  const mdRow = (fields: string[]) => '| ' + fields.join(' | ') + ' |';
  // Use the editor's inline tokens: aliases, nested styles and escapes have
  // already been resolved. A literal <br> inside code remains literal.
  const substitute = (t: Token) => {
    if (t.kind === 'html' && /^<br\s*\/?>$/i.test(source.slice(t.from, t.to))) return '\n';
    if (t.kind === 'tag') return source.slice(t.from, t.to);
    if (t.kind === 'code' || t.kind === 'math') return source.slice(t.start, t.end).replace(/\\\|/g, '|');
  };
  for (let row = top; row <= bottom; row++) {
    const index = row === 0 ? 0 : row + 1;
    const fields: string[] = [];
    let offset = offsets[index];
    for (let col = 0; col <= right; col++) {
      const raw = rows[index][col] ?? '';
      const start = offset;
      offset += raw.length + 1;
      if (col < left) continue;
      if (selected && !selected.has(row * width + col)) {
        fields.push('');
        continue;
      }
      let value = raw.trim();
      if (!markdown && value) {
        const from = start + raw.length - raw.trimStart().length;
        value = visibleText(source, tokens, { from, to: from + value.length }, substitute).label;
      }
      if (format === 'text') return value;
      fields.push(markdown ? value : delimited(value, delimiter));
    }
    lines.push(markdown ? mdRow(fields) : fields.join(delimiter));
    // A standalone Markdown fragment needs its own header. Never pull in
    // the original header when it lies outside the user's selection.
    if (markdown && row === top)
      lines.push(mdRow(rows[1].slice(left, right + 1).map(marker => marker.trim())));
  }
  return lines.join(format === 'CSV' ? '\r\n' : '\n');
}
