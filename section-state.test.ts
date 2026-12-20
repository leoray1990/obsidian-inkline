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

test('multiple groups are independent, support adjacent swaps and plain mode from any member', () => {
  const doc = snapshot('# 甲\nA\n# 乙\nB\n# 丙\nC\n# 丁\nD\n# 戊\nE');
  const [a,b,c,d,e] = sectionsOf(doc);
  const store = new SectionStore(fake);
  assert.equal(store.chooseColumns('', doc, a, 2, [41]), true);
  assert.equal(store.panels('', doc)[0].columns?.extra, c.title);
  assert.equal(store.chooseColumns('', doc, c, 2), true);
  let panels = store.panels('', doc);
  assert.deepEqual(panels.map(p => [p.from,p.to]), [[a.from,b.to],[c.from,d.to]]);
  assert.equal(panels[0].columns?.extra, undefined);
  assert.equal(panels[1].columns?.extra, e.title);
  const undo = store.snapshotChoices('');
  assert.equal(store.chooseColumns('', doc, b, 2), true);
  assert.deepEqual(store.panels('', doc).map(p => [p.from,p.to]), [[b.from,c.to]]);
  store.restoreChoices('', undo);
  undo[0].layout!.cuts[0] = 64;
  panels = store.panels('', doc);
  assert.deepEqual(panels[0].columns?.cuts, [41]);
  assert.equal(store.chooseColumns('', doc, d, 3), false);
  assert.equal(store.chooseColumns('', doc, a, 2, [95]), false);
  store.choose('', b, 'plain');
  assert.deepEqual(store.panels('', doc).map(p => p.key), [c.key]);
  store.choose('', c, 'plain');
  assert.deepEqual(store.panels('', doc), []);
});

test('mobile clamps a wide pair, drops a third pane without dropping source or desktop preferences', () => {
  const doc = snapshot('# 甲\nA\n# 乙\nB\n# 丙\nC\n# 丁');
  const [a,b,c,d] = sectionsOf(doc);
  const store = new SectionStore(fake);
  store.chooseColumns('', doc, a, 3, [33,60]);
  const panel = store.panels('', doc, undefined, undefined, true)[0];
  assert.deepEqual(panel.columns?.members, [a.title,b.title]);
  assert.equal(panel.columns?.extra, undefined);
  assert.equal(panel.to, b.to);
  assert.deepEqual(panel.columns?.cuts, [50]);
  assert.deepEqual(store.panels('', doc)[0].columns?.cuts, [33,60]);
  const cuts = [35];
  store.chooseColumns('', doc, c, 2, cuts);
  cuts[0] = 57;
  assert.equal(store.panels('', doc)[0].to, d.to);
  assert.deepEqual(store.panels('', doc)[0].columns?.cuts, [35]);
  assert.deepEqual(store.panels('', doc, undefined, undefined, true)[0].columns?.cuts, [40]);
});

test('columns suppress interior views without generating overlapping decorations', () => {
  const doc = snapshot('# 外\n## 甲\n- [ ] 早 | 起床\n## 乙\n### 一\n文字\n### 二\n- [x] 完成\n## 丙');
  const [root,a,task,b,one,two,subtask,c] = sectionsOf(doc);
  const store = new SectionStore(fake);
  const active = () => store.panels('', doc).map(p => p.key);
  store.choose('', task, 'time');
  store.choose('', subtask, 'time');
  store.chooseColumns('', doc, one, 2);
  store.chooseColumns('', doc, a, 2);
  assert.deepEqual(active(), [a.key]);
  store.choose('', root, 'tabs', 1);
  assert.deepEqual(active(), [root.key, one.key]);
  store.choose('', root, 'map');
  assert.deepEqual(active(), [root.key]);
  store.chooseColumns('', doc, a, 3);
  assert.deepEqual(active(), [a.key]);
  store.choose('', c, 'plain');
  assert.deepEqual(active(), [task.key, one.key]);
  store.choose('', root, 'tabs', 0);
  assert.deepEqual(active(), [root.key, task.key]);
  store.chooseColumns('', doc, b, 2);
  assert.deepEqual(active(), [task.key,b.key]);
});

test('stored groups explicitly map every heading on rename, do not adopt an inserted sibling', () => {
  const store = new SectionStore(fake);
  let doc = snapshot('# 日记\n## 天\nA\n## 天\nB\n## 天\nC');
  store.chooseColumns('', doc, sectionsOf(doc)[1], 2, [44]);
  const edit = (from: number,to: number,insert: string) => {
    const tr = EditorState.create({doc:doc.source}).update({ changes: {from,to,insert} });
    const old = doc;
    doc = snapshot(tr.newDoc.toString());
    return store.panels('',doc,old,tr);
  };
  const [first] = edit(2,4,'相册');
  assert.deepEqual(first.columns?.cuts, [44]);
  const pos = sectionsOf(doc)[2].from;
  assert.deepEqual(edit(pos,pos,'## 天\n'), []);
  assert.equal(edit(pos,pos+5,'')[0].to,sectionsOf(doc)[2].to);
  const offset = sectionsOf(doc)[2].title!.start;
  const afterRename = edit(offset,offset+1,'云层')[0];
  assert.deepEqual(afterRename.columns?.members, sectionsOf(doc).slice(1,3).map(s => s.title));
  assert.deepEqual(edit(pos, sectionsOf(doc)[3].from, ''), []);
  assert.deepEqual(store.snapshotChoices(''), []);
});

test('local column preferences restore without storing titles or changing raw Markdown', () => {
  const doc = snapshot('甲甲\n===\n正文\n\n乙乙\n===\n正文二\n');
  const saved = new Map<string, any>();
  const app = {
    loadLocalStorage: (k: string) => saved.get(k),
    saveLocalStorage: (k: string, v: unknown) => saved.set(k, JSON.parse(JSON.stringify(v))),
  } as unknown as App;
  const root = globalThis as any, previous = root.window;
  root.window = globalThis;
  try {
    const store = new SectionStore(app);
    store.chooseColumns('原始笔记.md', doc, sectionsOf(doc)[0], 2, [60]);
    const tr = EditorState.create({ doc: doc.source }).update({ changes: { from: 0, to: 2, insert: '测试' } });
    const next = snapshot(tr.newDoc.toString());
    assert.deepEqual(store.panels('原始笔记.md', next, doc, tr)[0].columns?.cuts, [60]);
    store.rename('原始笔记.md','重命名.md');
    store.flush();
    assert.doesNotMatch(JSON.stringify([...saved.values()]), /原始笔记|重命名|甲甲|乙乙|测试|正文/);
    const restored = new SectionStore(app);
    assert.deepEqual(restored.panels('重命名.md', next)[0].columns?.cuts, [60]);
    const raw = [...saved.values()][0];
    raw.files[0][1][0].layout.cuts = [97];
    assert.deepEqual(new SectionStore(app).panels('重命名.md', next), []);
  } finally {
    if (previous === undefined) delete root.window;
    else root.window = previous;
  }
});

test('resizing an unchanged group keeps paged content across saves and view undo', () => {
  const doc = snapshot('# A\nA\n# B\nB');
  const store = new SectionStore(fake);
  const first = sectionsOf(doc)[0];
  store.chooseColumns('', doc, first, 2);
  const page = store.panels('', doc)[0].page;
  const undo = store.snapshotChoices('');
  store.chooseColumns('', doc, first, 2, [60]);
  assert.equal(store.panels('', doc)[0].page, page);
  store.restoreChoices('', undo);
  assert.equal(store.panels('', doc)[0].page, page);
  assert.deepEqual(store.panels('', doc)[0].columns?.cuts, [50]);
});

test('typing after columns reuses their positions, while syntax and offset changes rebuild', () => {
  const store = new SectionStore(fake);
  let doc = snapshot('随笔\n\n# 春\n## 甲\nA\n## 乙\nB\n# 夏\n海边');
  store.chooseColumns('', doc, sectionsOf(doc)[1], 2, [48]);
  const before = store.panels('', doc)[0];
  const edit = (from: number, to: number, insert: string) => {
    const tr = EditorState.create({doc:doc.source}).update({ changes: {from,to,insert} });
    const old = doc;
    doc = snapshot(tr.newDoc.toString());
    return store.panels('', doc, old, tr)[0];
  };
  const tail = edit(doc.source.length, doc.source.length, '真好');
  assert.equal(tail, before);
  assert.equal(store.panels('', doc)[0], before);
  assert.equal(edit(0, 2, '正文'), before);
  const changed = edit(0, 2, '开场介绍');
  assert.notEqual(changed, before);
  assert.equal(changed.from, before.from + 2);
  const renamed = edit(doc.source.indexOf('乙'), doc.source.indexOf('乙') + 1, '乙方');
  assert.equal(renamed.to, doc.source.indexOf('\n# 夏'));
  assert.deepEqual(renamed.columns?.cuts, [48]);
  assert.notEqual(edit(doc.source.length, doc.source.length, '\n## 清晨'), renamed);
  assert.equal(edit(0, 4, '~~~'), undefined);
});
