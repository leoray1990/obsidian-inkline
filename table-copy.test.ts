import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from './parser';
import { batchTable } from './edits';
import { tableGrid, tableText, type TableFormat } from './table-copy';
import type { Cell } from './model';

const at = (row: number, col: number): Cell => ({ row, col });
function fixture(raw: string) {
  const source = '---\n标题: 测试\n---\n\n前文\n\n' + raw + '\n\n后文';
  const tokens = parse(source);
  const table = tokens.find(t => t.kind === 'table')!;
  assert.ok(table);
  const copy = (format: TableFormat | 'text', cells?: Cell[]) => tableText(source, tokens, table, format, cells);
  return { source, tokens, table, copy };
}

const raw = [
  '| 姓名 | 备注 | 数量 |',
  '| :--- | :---: | ---: |',
  '| **甲** | [[项目\\|别名]] | 001 |',
  '| [乙](https://example.org) | A\\|B |  |',
].join('\n');

test('single cell copies only the label, without field quoting or table delimiters', () => {
  const { copy } = fixture(raw);
  for (const [r, c, expected] of [
    [0, 2, '数量'], [1, 0, '甲'], [1, 1, '别名'], [1, 2, '001'],
    [2, 0, '乙'], [2, 1, 'A|B'], [2, 2, ''],
  ] as const) assert.equal(copy('text', [at(r, c)]), expected);
});

test('whole table retains Markdown exactly and exports one header in text formats', () => {
  const { copy } = fixture(raw);
  assert.equal(copy('Markdown'), raw);
  assert.equal(copy('TSV'), '姓名\t备注\t数量\n甲\t别名\t001\n乙\tA|B\t');
  assert.equal(copy('CSV'), '姓名,备注,数量\r\n甲,别名,001\r\n乙,A|B,');
});

test('partial Markdown has a local header, aligned columns and intact links', () => {
  const { copy } = fixture(raw);
  const cells = [at(2, 2), at(2, 1), at(1, 2), at(1, 1)];
  assert.equal(copy('Markdown', cells), '| [[项目\\|别名]] | 001 |\n| :---: | ---: |\n| A\\|B |  |');
  assert.equal(copy('TSV', cells), '别名\t001\nA|B\t');
  assert.equal(copy('CSV', cells), '别名,001\r\nA|B,');
  assert.deepEqual(cells[0], at(2, 2));
});

test('row and column handles include exactly the requested coordinates', () => {
  const { copy } = fixture(raw);
  const row = [at(2, 0), at(2, 1), at(2, 2)];
  const col = [at(0, 1), at(1, 1), at(2, 1)];
  assert.equal(copy('Markdown', row), '| [乙](https://example.org) | A\\|B |  |\n| :--- | :---: | ---: |');
  assert.equal(copy('CSV', row), '乙,A|B,');
  assert.equal(copy('TSV', col), '备注\n别名\nA|B');
  assert.equal(copy('Markdown', col), '| 备注 |\n| :---: |\n| [[项目\\|别名]] |\n| A\\|B |');
});

test('sparse, repeated and reversed selections leave unselected positions empty', () => {
  const { copy } = fixture(raw);
  const cells = [at(2, 1), at(0, 0), at(2, 1)];
  assert.equal(copy('CSV', cells), '姓名,\r\n,\r\n,A|B');
  assert.equal(copy('TSV', cells), '姓名\t\n\t\n\tA|B');
  assert.equal(copy('Markdown', cells), '| 姓名 |  |\n| :--- | :---: |\n|  |  |\n|  | A\\|B |');
});

test('delimiters, line breaks, quotes, literal HTML in code and nested styles', () => {
  const { copy } = fixture('| A | B | C |\n|---|---|---|\n| "1,2" | **x<br/>y** | a\tb |\n' +
    '| [**可见**](https://example.org) | `<br>\\|x` | #标签 |');
  assert.equal(copy('text', [at(1, 0)]), '"1,2"');
  assert.equal(copy('text', [at(1, 1)]), 'x\ny');
  assert.equal(copy('CSV'), 'A,B,C\r\n"""1,2""","x\ny",a\tb\r\n可见,<br>|x,#标签');
  assert.equal(copy('TSV'), 'A\tB\tC\n"""1,2"""\t"x\ny"\t"a\tb"\n可见\t<br>|x\t#标签');
});

test('optional edge pipes and short rows copy without enabling unsafe edits', () => {
  const sourceTable = 'A | B | C\n---|:---:|---:\n**甲** | 乙\n丙 | 丁 | 戊';
  const { source, table, copy } = fixture(sourceTable);
  assert.equal(copy('Markdown'), sourceTable);
  assert.equal(copy('CSV'), 'A,B,C\r\n甲,乙,\r\n丙,丁,戊');
  assert.equal(copy('text', [at(1, 2)]), '');
  assert.throws(() => batchTable(source, table, [at(1, 2)], 'clear'));
});

test('table inside a quote omits quote prefixes without shifting formatted cell offsets', () => {
  const { copy } = fixture('> > | 项目 | 内容 |\n> > | --- | --- |\n> > | 甲 | ==高亮== |');
  assert.equal(copy('Markdown'), '| 项目 | 内容 |\n| --- | --- |\n| 甲 | ==高亮== |');
  assert.equal(copy('TSV'), '项目\t内容\n甲\t高亮');
});

test('invalid coordinates never fall back to copying the entire table', () => {
  const { copy } = fixture(raw);
  for (const bad of [[], [at(-1, 0)], [at(3, 0)], [at(0, 3)], [at(0.5, 1)]])
    assert.throws(() => copy('Markdown', bad));
  assert.throws(() => copy('text', [at(0, 0), at(1, 0)]));
  assert.throws(() => copy('text'));
});

test('grid is reused only within the same immutable snapshot', () => {
  const a = fixture(raw);
  const b = fixture(raw.replace('001', '002'));
  assert.equal(tableGrid(a.source, a.table), tableGrid(a.source, a.table));
  assert.notEqual(tableGrid(a.source, a.table), tableGrid(b.source, b.table));
  assert.equal(a.copy('text', [at(1, 2)]), '001');
  assert.equal(b.copy('text', [at(1, 2)]), '002');
});
