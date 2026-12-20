import type { Snapshot } from './display';
import { outline, type Branch, type Run } from './section-model';

export interface Section {
  key: string;
  from: number;
  to: number;
  title?: Branch;
  run?: Run;
  /** Adjacent siblings by start offset, never by a matching title string. */
  before?: number;
  after?: number;
}
// Local presentation identities only. No paths, headings, task text or
// Markdown offsets are written to a note, a sidecar or synced plugin data.
export function id(s: string) {
  let a = 0x811c9dc5, b = 5381;
  for (let i = 0; i < s.length; i++) {
    const n = s.charCodeAt(i);
    a = Math.imul(a ^ n, 16777619);
    b = Math.imul(b, 33) ^ n;
  }
  return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
}

interface SectionIndex {
  all: Section[];
  byKey: Map<string, Section>;
  from: Map<number, Section>;
}
const outlines = new WeakMap<Snapshot, SectionIndex>();
export const indexed = (data: Snapshot) => outlines.has(data);
export const sectionsOf = (data: Snapshot) => sectionIndex(data).all;

/** Reuse the live preview parser. A note without any saved views only
 * needs this extra index when the user explicitly invokes a view action. */
export function sectionIndex(data: Snapshot): SectionIndex {
  const cached = outlines.get(data);
  if (cached) return cached;
  const { source, tokens } = data;
  const result: SectionIndex = { all: [], byKey: new Map(), from: new Map() };
  const { headings, lists } = outline(source, tokens, data);
  const counts = new Map<string, number>();
  const parents: Section[] = [];
  let h = 0, l = 0;
  while (h < headings.length || l < lists.length) {
    const isTitle = h < headings.length && (l === lists.length || headings[h].from <= lists[l].from);
    const title = isTitle ? headings[h++] : undefined;
    const run = isTitle ? undefined : lists[l++];
    const { from, to } = title ?? run!;
    let previous: Section | undefined;
    while (parents.length && parents[parents.length - 1].to < from) previous = parents.pop();
    const parent = parents[parents.length - 1]?.key ?? '';
    const stem = parent + (title ? '/h' + title.level + ':' + source.slice(title.start, title.end) : '/list');
    const order = counts.get(stem) ?? 0;
    counts.set(stem, order + 1);
    const item: Section = { title, run, from, to, key: id(stem + '\0' + order) };
    if (title) {
      // The last section popped from the stack is this heading's direct
      // predecessor, even when it owned nested headings and lists. A gap
      // containing a bare "#" is a real boundary without an editable token.
      if (previous && previous.title!.level === title.level && !/\S/.test(source.slice(previous.to, from))) {
        item.before = previous.from;
        previous.after = from;
      }
      if (title.token && title.token.from !== from) result.from.set(title.token.from, item);
      parents.push(item);
    }
    result.from.set(from, item);
    result.byKey.set(item.key, item);
    result.all.push(item);
  }
  outlines.set(data, result);
  return result;
}

export function direct(title: Branch) {
  return title.kids.filter(k => k.kind === 'heading');
}
export function sectionAt(data: Snapshot, pos: number, list: boolean, exact = false) {
  if (exact && !list) {
    const item = sectionIndex(data).from.get(pos);
    return item?.title ? item : undefined;
  }
  let match: Section | undefined;
  for (const item of sectionsOf(data)) {
    if (item.from > pos) break;
    if (item.to < pos || list !== !!item.run) continue;
    if (!exact || list || item.title?.token?.from === pos || item.from === pos) match = item;
  }
  return match;
}
