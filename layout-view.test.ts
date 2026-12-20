import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, type Range } from '@codemirror/state';
import { Decoration } from '@codemirror/view';
import type { App } from 'obsidian';
import { PhotoWidths, photoLines } from './layout-view';
import { groups } from './layout-model';
import { parse } from './parser';

const group = (text: string) => groups(text, parse(text))[0];
const a = '![灯塔](images/tower.svg)';
const b = '![[海浪.jpg]]';
const c = '![渔港](images/harbor.svg)';
const sample = a + ' 散步\n\n' + b + ' ' + c + '\n\n*海边*';

test('local photo widths survive reorder, stay vault-local and never store URLs', () => {
  let disk: unknown;
  let writes = 0;
  const app = {
    loadLocalStorage: () => disk,
    saveLocalStorage: (_: string, value: unknown) => { disk = value; writes++; },
  } as unknown as App;
  const widths = new PhotoWidths(app);
  const path = 'private/note.md';
  const g = group(sample);
  assert.deepEqual(widths.read(path, g), { lead: 45, pair: 50 });
  assert.equal(writes, 0);
  widths.set(path, g, 'lead', 58);
  widths.set(path, g, 'pair', 68);
  assert.equal(writes, 2);
  assert.doesNotMatch(JSON.stringify(disk), /private|images|海浪|tower|harbor|海边|note/);
  const restored = new PhotoWidths(app);
  const moved = group('另一段 ' + c + '\n\n' + a + ' ' + b);
  assert.deepEqual(restored.read(path, moved), { lead: 58, pair: 68 });
  assert.deepEqual(restored.read('other.md', moved), { lead: 45, pair: 50 });
  assert.deepEqual(restored.read(path, group(a + ' ' + b)), { lead: 45, pair: 50 });
});

test('layout stays usable with unavailable storage and bounds incorrect widths', () => {
  const fail = () => { throw new Error('quota'); };
  const widths = new PhotoWidths({ loadLocalStorage: fail, saveLocalStorage: fail } as unknown as App);
  const g = group(sample);
  widths.set('file', g, 'lead', 90);
  widths.set('file', g, 'pair', -4);
  assert.deepEqual(widths.read('file', g), { lead: 60, pair: 30 });
});

test('line decorations start exactly at the native line and do not consume editor content', () => {
  const widths = new PhotoWidths({ loadLocalStorage: () => [] } as unknown as App);
  for (const block of [sample, '正文 ' + a + '\n\n' + b + ' ' + c + '\n\n*海边*', [a,b,c].join(' ')]) {
    const doc = '# 图片\n\n' + block;
    const state = EditorState.create({ doc });
    const ranges: Range<Decoration>[] = [];
    photoLines(state, ranges, [group(doc)], widths, 'file');
    assert.equal(ranges.length, block === [a,b,c].join(' ') ? 1 : 3);
    for (const mark of ranges) {
      assert.equal(mark.from, mark.to);
      assert.equal(mark.from, state.doc.lineAt(mark.from).from);
    }
    assert.equal(state.doc.toString(), doc);
  }
});
