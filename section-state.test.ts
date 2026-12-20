import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import type { App } from 'obsidian';
import { parseDocument } from './parser';
import { SectionStore, sectionAt, sectionsOf, validSeparator } from './section-state';
import { fieldChange, visibleText } from './section-text';
import type { Edit } from './model';

const snapshot = (source: string) => ({ source, ...parseDocument(source), photos: [] });
const md = '# 行程\n- 日间 | 雨具\n\n## 水边\n- [ ] 日落 :: 留影\n\n## 山顶\n- [ ] 夜晚 | 观星\n\n# 后记\n另一节';
const s = snapshot(md);
const fake = { loadLocalStorage: () => null } as unknown as App;

test('nested timelines stay on their own tab, including custom separators in a map', () => {
  const store = new SectionStore(fake);
  const [plan, intro, , water, , hill] = sectionsOf(s);
  assert.equal(sectionAt(s, md.indexOf('留影'), true), water);
  assert.equal(sectionAt(s, md.indexOf('观星'), false)?.title?.level, 2);
  for (const r of [intro, hill]) store.choose('', r, 'time');
  store.choose('', water, 'time', 0, ' :: ');
  store.choose('', plan, 'tabs');
  const keys = () => store.panels('', s).map(p => p.key);
  assert.deepEqual(keys(), [plan.key, intro.key, water.key]);
  store.choose('', plan, 'tabs', 1);
  assert.deepEqual(keys(), [plan.key, intro.key, hill.key]);
  store.choose('', plan, 'map', 1);
  assert.deepEqual(keys(), [plan.key]);
  assert.equal(store.panels('', s)[0].separators?.get(water.from), ' :: ');
  store.choose('', plan, 'plain');
  assert.deepEqual(keys(), [intro.key, water.key, hill.key]);
  assert.deepEqual(store.panels('Other.md', s), []);
});

test('choices survive renames, reopening and moving a file without saving note text', () => {
  const saved = new Map<string, unknown>();
  const app = {
    loadLocalStorage: (k: string) => saved.get(k),
    saveLocalStorage: (k: string, v: unknown) => saved.set(k, JSON.parse(JSON.stringify(v))),
  } as unknown as App;
  const root = globalThis as any;
  const previous = root.window;
  root.window = globalThis;
  try {
    const store = new SectionStore(app);
    const [title, , , list] = sectionsOf(s);
    store.choose('旅行.md', title, 'tabs');
    store.choose('旅行.md', list, 'time', 0, ' :: ');
    const tr = EditorState.create({ doc: md }).update({ changes: [
      { from: 0, insert: '前言\n\n' },
      { from: 2, to: 4, insert: '计划' },
    ] });
    const next = snapshot(tr.newDoc.toString());
    assert.equal(store.panels('旅行.md', next, s, tr).length, 2);
    store.rename('旅行.md', '海岛.md');
    store.flush();
    const text = JSON.stringify([...saved.values()]);
    assert.doesNotMatch(text, /旅行|海岛|行程|水边|留影|计划/);
    const restored = new SectionStore(app);
    assert.deepEqual(restored.panels('旅行.md', next), []);
    assert.deepEqual(restored.panels('海岛.md', next).map(p => p.mode), ['tabs', 'time']);
  } finally {
    if (previous === undefined) delete root.window;
    else root.window = previous;
  }
});

test('identical sibling names, duplicate titles and separate lists do not collide', () => {
  const doc = snapshot('# 日期\n## 晨\n- 一\n\n正文\n\n- 二\n## 晨\n- 三\n# 日期\n## 晨\n- 四');
  const all = sectionsOf(doc);
  assert.equal(new Set(all.map(v => v.key)).size, all.length);
  assert.equal(all.filter(v => v.run).length, 4);
  assert.equal(validSeparator(' | '), true);
  assert.equal(validSeparator(' → '), true);
  assert.equal(validSeparator(''), false);
  assert.equal(validSeparator('a\nb'), false);
});

function apply(src: string, edits: Edit[]) {
  return EditorState.create({doc:src}).update({changes:edits}).newDoc.toString();
}
test('node editing retains formatting, destinations, aliases and emoji', () => {
  for (const [source, before, after, expected] of [
    ['**出发**','出发','集合','**集合**'],
    ['请 **出发** 吧','请 出发 吧','请 立即出发 吧','请 **立即出发** 吧'],
    ['见 [行程](trip.md "时间")','见 行程','见 行程单','见 [行程单](trip.md "时间")'],
    ['[[会议]]','会议','晨会','[[会议|晨会]]'],
    ['[[会议|晨会]]','晨会','周会','[[会议|周会]]'],
    ['晚霞 ==🟠颜色==','晚霞 颜色','晚霞 橙色','晚霞 ==🟠橙色=='],
    ['南侧 🌅','南侧 🌅','南侧 🌄','南侧 🌄'],
  ]) {
    const snap = snapshot(source), span = {from:0,to:source.length};
    assert.equal(visibleText(source, snap.tokens, span).label, before);
    assert.equal(apply(source, fieldChange(source, snap.tokens, span, after)), expected);
  }
});
test('edits across protected formatting fail before changing the document', () => {
  const text = '关系 **说明** 和 [目标](safe)';
  const doc = snapshot(text), span = {from:0,to:text.length};
  assert.throws(() => fieldChange(text, doc.tokens, span, '替换全部'));
  assert.throws(() => fieldChange(text, doc.tokens, span, '多行\n文字'));
});
