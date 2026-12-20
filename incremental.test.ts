import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChangeSet, Text, type ChangeSpec } from '@codemirror/state';
import { parseDocument, parse } from './parser';

const block = [
  '## 日落',
  '',
  '正文 **重点** [[海岸|别名]] ==🔴高亮== [外链](https://example.org)',
  '',
  '- [x] 清单',
  '- 第二条',
  '',
  '> [!tip]- 天气',
  '> 阴',
  '',
  '~~~js',
  'x()',
  '~~~',
  '',
  '| 地点 | 时间 |',
  '| --- | --- |',
  '| 渔港 | 日落 |',
  '',
  '$$',
  'x^2',
  '$$',
  '',
  '%%',
  '批注',
  '%%',
  '',
  '脚注[^a]',
  '[^a]: 两行',
  '    续行',
  '',
  '',
].join('\n');

function documentWithEdits(initial: string) {
  let doc = Text.of(initial.split('\n'));
  let previous = parseDocument(initial);
  return (change: ChangeSpec) => {
    const changes = ChangeSet.of(change, doc.length);
    doc = changes.apply(doc);
    const current = doc.toString();
    previous = parseDocument(current, previous, changes);
    assert.deepEqual(previous.tokens, parse(current));
    return current;
  };
}

test('incremental edits preserve absolute offsets through YAML, multi-range changes and fences', () => {
  const original = '---\ntitle: note\n---\n' + block.repeat(12);
  const edit = documentWithEdits(original);
  let source = edit({ from: 11, to: 15, insert: '海湾' });
  source = edit([
    { from: source.indexOf('清单'), insert: '😀' },
    { from: source.lastIndexOf('渔港'), to: source.lastIndexOf('渔港') + 2, insert: '港口' },
  ]);
  const fence = source.indexOf('~~~js');
  source = edit({ from: fence, to: fence + 3 });
  source = edit({ from: fence, insert: '~~~' });
  const closing = source.lastIndexOf('$$');
  source = edit({ from: closing, to: closing + 2 });
  source = edit({ from: closing, insert: '$$' });
  source = edit({ from: 0, to: 3 });
  edit({ from: 0, to: source.length, insert: block });
});

test('successive edits of mixed Markdown match independent full parses', () => {
  let seed = 713;
  const pick = (n: number) => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) % n;
  const insertions = [
    '字',
    ' ',
    '\n',
    '\n\n',
    '**',
    '~~~',
    '> ',
    '%%',
    '$$',
    '|',
    '',
    '# ',
    '- ',
    '\t',
    '==',
    '😀',
  ];
  let source = block.repeat(7);
  const edit = documentWithEdits(source);
  for (let i = 0; i < 160; i++) {
    const from = pick(source.length);
    const to = Math.min(from + pick(4), source.length);
    source = edit({ from, to, insert: insertions[pick(insertions.length)] });
  }
});
