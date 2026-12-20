import { MapMode, StateEffect, type Transaction, type Line } from '@codemirror/state';
import type { App } from 'obsidian';
import type { Snapshot } from './display';
import { direct, id, indexed, sectionIndex, type Section } from './section-index';
import { columnPlan, columnSequence, defaultCuts, validCuts, validLayout,
  type ColumnLayout, type ColumnPlan } from './column-model';
export { direct, sectionAt, sectionsOf, type Section } from './section-index';

export type Mode = 'tabs' | 'map' | 'time' | 'columns';
export interface Choice {
  key: string;
  mode: Mode;
  index: number;
  separator: string;
  layout?: ColumnLayout;
}
export interface Panel extends Section, Choice {
  folded: Set<number>;
  page: { limit: number };
  separators?: Map<number, string>;
  columns?: ColumnPlan;
}
export const sectionsChanged = StateEffect.define<null>();
const storage = 'inkline:sections:1';
export const defaultSeparator = ' | ';
export const validSeparator = (s: unknown): s is string =>
  typeof s === 'string' && s.length > 0 && s.length <= 20 && !/[\r\n]/.test(s);

// Persist only view settings. Reject malformed groups rather than inferring
// which adjacent text the user wanted to replace with a widget.
function copyChoices(rows: Choice[]): Choice[] {
  const result: Choice[] = [];
  for (const c of rows.slice(-64)) {
    if (typeof c?.key !== 'string' || !Number.isSafeInteger(c.index) || c.index < 0 ||
        !validSeparator(c.separator)) continue;
    const { key, mode, index, separator, layout } = c;
    if (mode === 'columns') {
      if (validLayout(key, layout)) result.push({ key, mode, index, separator,
        layout: { keys: layout.keys.slice(), cuts: layout.cuts.slice() } });
    } else if (mode === 'time' || mode === 'tabs' || mode === 'map')
      result.push({ key, mode, index, separator });
  }
  return result;
}

/** Tracking the opening marker avoids transferring a removed heading to
 * its successor. A Setext rename can replace the first character itself;
 * its surviving end marker still identifies the correct heading. */
function mappedHeading(previous: Section, current: Map<number, Section>, tr: Transaction) {
  const at = tr.changes.mapPos(previous.from, 1, MapMode.TrackAfter);
  const item = current.get(at ?? tr.changes.mapPos(previous.from, -1));
  if (!previous.title || !item?.title || item.title.level !== previous.title.level) return;
  if (at === null && item.title.token!.to !== tr.changes.mapPos(previous.title.token!.to, 1)) return;
  return item;
}

// Fast path for typing in ordinary paragraphs outside a column group.
// Check the actual syntax on both sides of the edit: plain-looking Setext
// titles, YAML and newly opened comments must trigger a full refresh.
function plainLine(data: Snapshot, line: Line) {
  return line.from >= data.skip && line.length < 2048 &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ，。！？、；：,.!?]*$/u.test(line.text) &&
    data.tree.resolve(line.from - data.skip, 1).name === 'Paragraph';
}

function unaffected(panels: Panel[], previous: Snapshot, next: Snapshot, tr: Transaction) {
  let ok = true;
  tr.changes.iterChangedRanges((a, b, c, d) => {
    if (!ok) return;
    const before = tr.startState.doc.lineAt(a), after = tr.newDoc.lineAt(c);
    if (b > before.to || d > after.to || !plainLine(previous, before) || !plainLine(next, after)) {
      ok = false;
      return;
    }
    const stable = (s: { from: number; to: number }) =>
      before.from > s.to || (before.to < s.from && d - c === b - a);
    for (const panel of panels) {
      const extra = panel.columns!.extra;
      if (!stable(panel) || (extra && !stable(extra))) { ok = false; break; }
    }
  });
  return ok;
}

/** Keep the most recent choices in vault-scoped local storage. Changes to
 * a heading re-key its subtree after a transaction, never during text input. */
export class SectionStore {
  private byFile = new Map<string, Choice[]>();
  private groups = new WeakMap<Snapshot, { rows: Choice[]; mobile: boolean; panels: Panel[] }>();
  private folded = new WeakMap<Choice, Set<number>>();
  private pages = new WeakMap<Choice, { limit: number }>();
  private pending = 0;
  separator = defaultSeparator;

  constructor(private readonly app: App) {
    try {
      const raw = app.loadLocalStorage(storage);
      if (validSeparator(raw?.separator)) this.separator = raw.separator;
      if (!Array.isArray(raw?.files)) return;
      for (const pair of raw.files.slice(-160)) {
        if (!Array.isArray(pair) || typeof pair[0] !== 'string' || !Array.isArray(pair[1])) continue;
        const entries = copyChoices(pair[1]);
        if (entries.length) this.byFile.set(pair[0], entries);
      }
    } catch { /* Keep the session usable if local storage is disabled. */ }
  }

  private remember(file: string, rows: Choice[]) {
    this.byFile.delete(file);
    if (rows.length) this.byFile.set(file, rows.slice(-64));
    if (this.byFile.size > 160) this.byFile.delete(this.byFile.keys().next().value!);
    if (file) this.saveSoon();
  }

  private saveSoon() {
    if (!this.pending) this.pending = window.setTimeout(() => this.flush(), 250);
  }

  flush() {
    if (!this.pending) return;
    window.clearTimeout(this.pending);
    this.pending = 0;
    try {
      this.app.saveLocalStorage(storage, {
        separator: this.separator,
        files: Array.from(this.byFile).filter(([key]) => key !== ''),
      });
    } catch { /* The in-memory choices still work. */ }
  }

  setDefault(separator: string) {
    if (!validSeparator(separator)) return;
    this.separator = separator;
    this.saveSoon();
  }

  snapshotChoices(path: string): Choice[] {
    return copyChoices(this.byFile.get(path ? id(path) : '') ?? []);
  }

  restoreChoices(path: string, rows: Choice[]) {
    const file = path ? id(path) : '';
    const previous = new Map(this.byFile.get(file)?.map(c => [c.key, c]));
    const restored = copyChoices(rows);
    for (const row of restored) {
      const before = previous.get(row.key);
      if (!before || before.mode !== row.mode ||
          before.layout?.keys.join() !== row.layout?.keys.join()) continue;
      const page = this.pages.get(before), folded = this.folded.get(before);
      if (page) this.pages.set(row, page);
      if (folded) this.folded.set(row, folded);
    }
    this.remember(file, restored);
  }

  choose(path: string, item: Section, mode: Mode | 'plain', index = 0, separator = this.separator) {
    if (mode === 'columns') return; // Needs a verified sibling sequence.
    const file = path ? id(path) : '';
    const rows = (this.byFile.get(file) ?? []).filter(c =>
      c.key !== item.key && !c.layout?.keys.includes(item.key));
    if (mode !== 'plain') rows.push({ key: item.key, mode, index, separator });
    this.remember(file, rows);
  }

  chooseColumns(path: string, data: Snapshot, start: Section, count: 2 | 3, cuts = defaultCuts(count)) {
    const group = columnSequence(data, start, count);
    if (!group || !validCuts(count, cuts)) return false;
    const file = path ? id(path) : '';
    const keys = group.map(s => s.key);
    const { byKey } = sectionIndex(data);
    const prior = this.byFile.get(file) ?? [];
    let same: Choice | undefined;
    const rows = prior.filter(c => {
      if (c.layout && c.layout.keys.length === count && c.layout.keys.every((k, i) => keys[i] === k)) {
        same = c;
        return true;
      }
      if (c.key === start.key || c.layout?.keys.some(k => keys.includes(k))) return false;
      // Explicitly changing a tab strip or enclosing view to columns must
      // expose the selected range. Views inside it may resume on ungroup.
      const parent = byKey.get(c.key);
      if (!parent?.title || parent.from >= start.from) return true;
      if (c.layout) {
        const last = byKey.get(c.layout.keys[c.layout.keys.length - 1]);
        return !last || last.to < start.from;
      }
      if (parent.to < start.from) return true;
      if (c.mode === 'map') return false;
      if (c.mode === 'tabs') {
        const children = direct(parent.title);
        const active = children[Math.min(children.length - 1, c.index)];
        return active && active.from < start.from && active.to >= group[count - 1].to;
      }
      return true;
    });
    // Width-only changes keep the per-column page limits and the current
    // order in local history. Releasing an unmoved handle is a no-op.
    if (same) {
      if (prior.length === rows.length && cuts.every((v, i) => v === same!.layout!.cuts[i])) return true;
      same.layout = { keys, cuts: cuts.slice() };
    } else rows.push({ key: start.key, mode: 'columns', index: 0, separator: this.separator,
      layout: { keys, cuts: cuts.slice() } });
    this.remember(file, rows);
    return true;
  }

  rename(oldPath: string, path: string) {
    const rows = this.byFile.get(id(oldPath));
    if (!rows) return;
    this.byFile.delete(id(oldPath));
    if (path) this.remember(id(path), rows);
    else this.saveSoon();
  }

  private remap(file: string, rows: Choice[], previous: Snapshot, data: Snapshot, tr: Transaction) {
    const old = sectionIndex(previous).byKey;
    const current = sectionIndex(data).from;
    let dirty = false;
    const updated: Choice[] = [];
    for (const choice of rows) {
      const prior = old.get(choice.key);
      if (prior && choice.layout) {
        // Map each member separately, including duplicate siblings. A new
        // heading between members suspends the group until they are again
        // adjacent. A deleted member must not select the next duplicate.
        const keys: string[] = [];
        for (const key of choice.layout.keys) {
          const before = old.get(key);
          const after = before && mappedHeading(before, current, tr);
          if (!after) break;
          keys.push(after.key);
        }
        if (keys.length !== choice.layout.keys.length || new Set(keys).size !== keys.length) {
          dirty = true;
          continue;
        }
        if (keys.some((key, i) => key !== choice.layout!.keys[i])) {
          choice.key = keys[0];
          choice.layout.keys = keys;
          dirty = true;
        }
      } else if (prior) {
        const folded = this.folded.get(choice);
        if (folded?.size) this.folded.set(choice, new Set(Array.from(folded, n => tr.changes.mapPos(n, 1))));
        const next = current.get(tr.changes.mapPos(prior.from, 1));
        if (next && !!next.run === !!prior.run && next.key !== choice.key) {
          choice.key = next.key;
          dirty = true;
        }
      }
      updated.push(choice);
    }
    if (!dirty) return rows;
    this.remember(file, updated);
    return this.byFile.get(file) ?? [];
  }

  panels(path: string, data: Snapshot, previous?: Snapshot, tr?: Transaction, mobile = false): Panel[] {
    if (!this.byFile.size) return [];
    const file = path ? id(path) : '';
    let rows = this.byFile.get(file);
    if (!rows) return [];
    const cached = this.groups.get(data);
    if (cached?.rows === rows && cached.mobile === mobile) return cached.panels.slice();
    if (previous && tr?.docChanged && previous !== data) {
      const prior = this.groups.get(previous);
      if (prior?.rows === rows && prior.mobile === mobile && unaffected(prior.panels, previous, data, tr)) {
        this.groups.set(data, prior);
        return prior.panels.slice();
      }
      if (indexed(previous) || prior) rows = this.remap(file, rows, previous, data, tr);
    }
    const { byKey } = sectionIndex(data);

    // Visit at most the 64 saved choices, in source order, on view changes.
    const items: { item: Section; choice: Choice }[] = [];
    const occupied = new Set<string>();
    for (const choice of rows) {
      const item = byKey.get(choice.key);
      if (!item || !!item.run !== (choice.mode === 'time')) continue;
      items.push({ item, choice });
      if (choice.layout) for (const key of choice.layout.keys) occupied.add(key);
    }
    items.sort((a, b) => a.item.from - b.item.from);
    const panels: Panel[] = [];
    const hidden: { from: number; to: number }[] = [];
    let map: Panel | undefined;
    for (const { item, choice } of items) {
      if (map && item.from <= map.to && item.run) {
        const overrides = map.separators ??= new Map();
        for (const node of item.run.items) overrides.set(node.from, choice.separator);
      }
      if (hidden.some(range => item.from >= range.from && item.from <= range.to)) continue;
      let index = choice.index, to = item.to;
      let columns: ColumnPlan | undefined;
      if (choice.mode === 'tabs') {
        const children = direct(item.title!);
        if (!children.length) continue;
        index = Math.min(index, children.length - 1);
        // A list in the introduction belongs above the tab strip.
        hidden.push({ from: children[0].from, to: children[index].token!.to });
        if (index + 1 < children.length)
          hidden.push({ from: children[index + 1].from, to: item.to });
      } else if (choice.mode === 'columns') {
        columns = columnPlan(data, item, choice.layout!, mobile, occupied);
        if (!columns) continue;
        to = columns.members[columns.members.length - 1].to;
        if (hidden.some(range => item.from < range.from && to >= range.from)) continue;
        hidden.push({ from: item.from, to });
      } else hidden.push(item);
      let folded = this.folded.get(choice);
      if (!folded) this.folded.set(choice, folded = new Set());
      let page = this.pages.get(choice);
      if (!page) this.pages.set(choice, page = { limit: 100 });
      const panel = { ...item, ...choice, index, folded, page, to, columns };
      if (panel.mode === 'map') map = panel;
      panels.push(panel);
    }
    // Only complete groups can be reused. A previously missing or hidden
    // view may reappear as edits change the surrounding document.
    if (panels.length === rows.length && panels.length &&
        panels.every(p => p.columns && p.columns.members.length === p.layout!.keys.length))
      this.groups.set(data, { rows, mobile, panels: panels.slice() });
    return panels;
  }
}
