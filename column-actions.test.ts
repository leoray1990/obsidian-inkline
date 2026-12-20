import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { App } from 'obsidian';
import { parseDocument } from './parser';
import { SectionStore, sectionsOf } from './section-state';
import { columnRequests, layoutHistory, recordLayout } from './column-actions';

const source = '# 旅行\n## A\n正文\n## B\n- [ ] 待办\n## C\n另一段';
const data = { source, ...parseDocument(source), photos: [] };
const [parent, first] = sectionsOf(data);

test('the parent and sibling entry points both restrict three columns to desktop', () => {
  for (const section of [parent, first]) {
    const count = (mobile: boolean) =>
      columnRequests(data, section, mobile, true).map(c => c.option.members.length);
    assert.deepEqual(count(true), [2]);
    assert.deepEqual(count(false), [2, 3]);
  }
});

test('column history is local to an unchanged document and never edits Markdown', () => {
  const store = new SectionStore({ loadLocalStorage() {} } as unknown as App);
  let state = EditorState.create({ doc: source });
  const view = {
    get state() { return state; },
    dispatch(change: Parameters<EditorState['update']>[0]) {
      const tr = state.update(change);
      assert.equal(tr.docChanged, false);
      state = tr.state;
    },
  } as unknown as EditorView;
  const remember = (cuts: number[]) =>
    recordLayout(view, store, '', () => store.chooseColumns('', data, first, 2, cuts));
  const cuts = () => store.panels('', data)[0]?.columns?.cuts;
  const step = (redo = false) => layoutHistory(view, store, '', redo);
  remember([50]); remember([40]); remember([40]);
  assert.ok(step()); assert.deepEqual(cuts(), [50]);
  assert.ok(step()); assert.equal(cuts(), undefined);
  assert.ok(!step()); assert.ok(step(true)); assert.deepEqual(cuts(), [50]);
  remember([60]); assert.ok(!step(true));
  assert.equal(state.doc.toString(), source);
  store.chooseColumns('', data, first, 3);
  assert.ok(!step(), 'another view changed the saved preferences');
  remember([55]);
  state = state.update({ changes: { from: 0, insert: '序言\n' } }).state;
  assert.ok(!step(), 'the document has changed');
});
