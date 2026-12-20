import { StateEffect, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { Snapshot } from './display';
import { childColumns, columnOptions, type ColumnOption, type ColumnPlan } from './column-model';
import { sectionsChanged, type SectionStore, type Section, type Choice } from './section-state';
import { visibleText } from './section-text';
import type { Branch } from './section-model';
import type { Popup, Tool } from './popup';

/** Width changes have no effect on inline decorations or atomic boundaries. */
export const columnWidthsChanged = StateEffect.define<{ from: number; cuts: number[] }>();

type History = { path: string; doc: Text; current: string; undo: Choice[][]; redo: Choice[][] };
// Keep layout undo out of Obsidian's Markdown history. A changed document or
// another pane's changed preferences invalidates these local snapshots.
const histories = new WeakMap<EditorView, History>();

export function discardLayoutHistory(view: EditorView) {
  histories.delete(view);
}

/** The same buttons are available from grouped and ungrouped headings,
 * including right after the final group was restored to a single column. */
export function historyTools(view: EditorView, store: SectionStore, path: string, popup: Popup): Tool[] {
  const tools: Tool[] = [];
  for (const redo of [false, true]) {
    if (!layoutHistory(view, store, path, redo, true)) continue;
    tools.push({
      icon: redo ? 'redo-2' : 'undo-2', label: redo ? '重做分栏调整' : '撤销分栏调整',
      run() { popup.close(); layoutHistory(view, store, path, redo); },
    });
  }
  return tools;
}

export function recordLayout(view: EditorView, store: SectionStore, path: string, apply: () => boolean) {
  const before = store.snapshotChoices(path);
  if (!apply()) return false;
  const key = JSON.stringify(before), current = JSON.stringify(store.snapshotChoices(path));
  if (key === current) return true;
  const prior = histories.get(view), doc = view.state.doc;
  const undo = prior?.path === path && prior.doc === doc && prior.current === key ? prior.undo : [];
  undo.push(before);
  if (undo.length > 20) undo.shift();
  histories.set(view, { path, doc, current, undo, redo: [] });
  return true;
}

export function layoutHistory(view: EditorView, store: SectionStore, path: string,
  redo: boolean, checking = false) {
  const h = histories.get(view);
  if (!h || h.path !== path || view.state.doc !== h.doc) return false;
  const from = redo ? h.redo : h.undo, to = redo ? h.undo : h.redo;
  if (!from.length) return false;
  const now = store.snapshotChoices(path);
  if (JSON.stringify(now) !== h.current) return false;
  if (!checking) {
    const target = from.pop()!;
    to.push(now);
    store.restoreChoices(path, target);
    h.current = JSON.stringify(target);
    view.dispatch({ effects: sectionsChanged.of(null), userEvent: 'select.inkline' });
  }
  return true;
}

export interface ColumnRequest { start: Section; count: 2 | 3; cuts?: number[] }

export function columnRequests(data: Snapshot, item: Section, mobile: boolean, children: boolean) {
  const options = columnOptions(data, item.from).filter(o => !mobile || o.members.length === 2);
  const child = children && childColumns(data, item.from);
  const choices: { option: ColumnOption; child: boolean }[] = options.map(option => ({ option, child: false }));
  if (child) {
    choices.push({ option: { start: child.start, members: child.members.slice(0, 2) }, child: true });
    if (!mobile && child.members.length === 3) choices.push({ option: child, child: true });
  }
  return choices;
}

export function showColumnMenu(
  popup: Popup, data: Snapshot, item: Section, mobile: boolean,
  apply: (choice: ColumnRequest | null) => void, current?: ColumnPlan, history: Tool[] = [],
) {
  const choices = columnRequests(data, item, mobile, !current);
  const label = (n: Branch) => visibleText(data.source, data.tokens, { from: n.start, to: n.end }).label;
  const bar: Tool[] = [];
  const multiple = choices.filter(o => !o.child && o.option.members.length === 3).length > 1;
  for (const { option: { start, members }, child } of choices) {
    const count = members.length === 2 ? 2 : 3;
    const selected = current?.members.length === count && current.members[0].from === start.from;
    const text = child ? (count === 2 ? '前两个子标题并排' : '前三个子标题并排')
      : count === 2 ? '与「' + label(members.find(m => m.from !== item.from)!) + '」并排'
      : multiple ? '三栏 · ' + label(members[0]) + ' 到 ' + label(members[2]) : '三个标题并排';
    bar.push({
      icon: 'columns-' + count, label: text, active: selected,
      run() { popup.close(); if (!selected) apply({ start, count }); },
    });
  }
  if (current) bar.push({ icon: 'align-left', label: '恢复单栏', run() { popup.close(); apply(null); } });
  bar.push(...history);
  if (!bar.length) { popup.close(); return false; }
  popup.tools(bar, 'H' + item.title!.level + ' · ' + label(item.title!));
  return true;
}
