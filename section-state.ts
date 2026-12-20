import { StateEffect, type Transaction } from '@codemirror/state';
import type { App } from 'obsidian';
import type { Snapshot } from './display';
import { outline, type Branch, type Run } from './section-model';

export type Mode = 'tabs' | 'map' | 'time';
export interface Choice {
  key: string;
  mode: Mode;
  index: number;
  separator: string;
}
export interface Section {
  key: string;
  from: number;
  to: number;
  title?: Branch;
  run?: Run;
}
export interface Panel extends Section, Choice {
  folded: Set<number>;
  page: { limit: number };
  separators?: Map<number, string>;
}
export const sectionsChanged = StateEffect.define<null>();
const storage = 'inkline:sections:1';
export const defaultSeparator = ' | ';
export const validSeparator = (s: unknown): s is string =>
  typeof s === 'string' && s.length > 0 && s.length <= 20 && !/[\r\n]/.test(s);

// Local presentation identities only. No paths, headings, task text or
// Markdown offsets are written to a note, a sidecar or synced plugin data.
function id(s: string) {
  let a = 0x811c9dc5, b = 5381;
  for (let i = 0; i < s.length; i++) {
    const n = s.charCodeAt(i);
    a = Math.imul(a ^ n, 16777619);
    b = Math.imul(b, 33) ^ n;
  }
  return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
}

const outlines = new WeakMap<Snapshot, Section[]>();
/** Reuse the live preview parser. A note without any saved views only
 * needs this extra index when the user explicitly invokes a view action. */
export function sectionsOf(data: Snapshot): Section[] {
  const cached = outlines.get(data);
  if (cached) return cached;
  const { source, tokens } = data;
  const result: Section[] = [];
  const { headings, lists } = outline(source, tokens, data);
  const counts = new Map<string, number>();
  const parents: Section[] = [];
  let h = 0, l = 0;
  while (h < headings.length || l < lists.length) {
    const isTitle = h < headings.length && (l === lists.length || headings[h].from <= lists[l].from);
    const title = isTitle ? headings[h++] : undefined;
    const run = isTitle ? undefined : lists[l++];
    const { from, to } = title ?? run!;
    while (parents.length && parents[parents.length - 1].to < from) parents.pop();
    const parent = parents[parents.length - 1]?.key ?? '';
    const stem = parent + (title ? '/h' + title.level + ':' + source.slice(title.start, title.end) : '/list');
    const order = counts.get(stem) ?? 0;
    counts.set(stem, order + 1);
    const item = { title, run, from, to, key: id(stem + '\0' + order) };
    if (title) parents.push(item);
    result.push(item);
  }
  outlines.set(data, result);
  return result;
}

export function direct(title: Branch) {
  return title.kids.filter(k => k.kind === 'heading');
}
export function sectionAt(data: Snapshot, pos: number, list: boolean, exact = false) {
  let match: Section | undefined;
  for (const item of sectionsOf(data)) {
    if (item.from > pos) break;
    if (item.to < pos || list !== !!item.run) continue;
    if (!exact || list || item.title?.token?.from === pos || item.from === pos) match = item;
  }
  return match;
}

/** Keep the most recent choices in vault-scoped local storage. Changes to
 * a heading re-key its subtree after a transaction, never during text input. */
export class SectionStore {
  private byFile = new Map<string, Choice[]>();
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
        const entries = pair[1].slice(-64).filter((c: Choice) =>
          typeof c?.key === 'string' && ['time', 'tabs', 'map'].includes(c.mode) &&
          Number.isSafeInteger(c.index) && c.index >= 0 && validSeparator(c.separator));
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

  choose(path: string, item: Section, mode: Mode | 'plain', index = 0, separator = this.separator) {
    const file = path ? id(path) : '';
    const rows = (this.byFile.get(file) ?? []).filter(c => c.key !== item.key);
    if (mode !== 'plain') rows.push({ key: item.key, mode, index, separator });
    this.remember(file, rows);
  }

  rename(oldPath: string, path: string) {
    const rows = this.byFile.get(id(oldPath));
    if (!rows) return;
    this.byFile.delete(id(oldPath));
    if (path) this.remember(id(path), rows);
    else this.saveSoon();
  }

  panels(path: string, data: Snapshot, previous?: Snapshot, tr?: Transaction): Panel[] {
    if (!this.byFile.size) return [];
    const file = path ? id(path) : '';
    const rows = this.byFile.get(file);
    if (!rows) return [];
    const items = sectionsOf(data);
    if (previous && tr?.docChanged && previous !== data && outlines.has(previous)) {
      // A normal edit maps positions, including renames and inserted siblings.
      // Reopening a file instead looks up the structural identities directly.
      const old = new Map(sectionsOf(previous).map(x => [x.key, x]));
      const current = new Map(items.map(x => [x.from, x]));
      let dirty = false;
      for (const choice of rows) {
        const prior = old.get(choice.key);
        if (!prior) continue;
        const folded = this.folded.get(choice);
        if (folded?.size) this.folded.set(choice, new Set(Array.from(folded, n => tr.changes.mapPos(n, 1))));
        const next = current.get(tr.changes.mapPos(prior.from, 1));
        if (next && !!next.run === !!prior.run && next.key !== choice.key) {
          choice.key = next.key;
          dirty = true;
        }
      }
      if (dirty) this.saveSoon();
    }
    const byKey = new Map(rows.map(row => [row.key, row]));
    const panels: Panel[] = [];
    const hidden: { from: number; to: number }[] = [];
    let map: Panel | undefined;
    for (const item of items) {
      const choice = byKey.get(item.key);
      if (!choice || !!item.run !== (choice.mode === 'time')) continue;
      if (map && item.from <= map.to && item.run) {
        const overrides = map.separators ??= new Map();
        for (const node of item.run.items) overrides.set(node.from, choice.separator);
      }
      if (hidden.some(range => item.from >= range.from && item.from <= range.to)) continue;
      let index = choice.index;
      if (choice.mode === 'tabs') {
        const children = direct(item.title!);
        if (!children.length) continue;
        index = Math.min(index, children.length - 1);
        // A list in the introduction belongs above the tab strip.
        hidden.push({ from: children[0].from, to: children[index].token!.to });
        if (index + 1 < children.length)
          hidden.push({ from: children[index + 1].from, to: item.to });
      } else hidden.push(item);
      let folded = this.folded.get(choice);
      if (!folded) this.folded.set(choice, folded = new Set());
      let page = this.pages.get(choice);
      if (!page) this.pages.set(choice, page = { limit: 100 });
      const panel = { ...item, ...choice, index, folded, page };
      if (panel.mode === 'map') map = panel;
      panels.push(panel);
    }
    return panels;
  }
}
