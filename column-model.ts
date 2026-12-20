import type { Snapshot } from './display';
import type { Branch } from './section-model';
import { sectionIndex, type Section } from './section-index';

export interface ColumnPlan {
  members: Branch[];
  /** Cumulative divider positions, from the left edge, in percent. */
  cuts: number[];
  /** Optional third sibling for expanding a pair without splitting another group. */
  extra?: Branch;
}

export interface ColumnLayout {
  /** One local structural key per member, in source order. */
  keys: string[];
  cuts: number[];
}

export interface ColumnOption {
  start: Section;
  members: Branch[];
}

export function defaultCuts(count: 2 | 3): number[] {
  return count === 2 ? [50] : [33.33, 66.67];
}

export function validCuts(count: 2 | 3, cuts: unknown): cuts is number[] {
  if (!Array.isArray(cuts) || cuts.length !== count - 1) return false;
  const min = count === 2 ? 31 : 24;
  let previous = 0;
  for (const cut of cuts) {
    if (!Number.isFinite(cut) || cut - previous < min) return false;
    previous = cut;
  }
  return 100 - previous >= min;
}

export function validLayout(key: string, layout?: ColumnLayout): layout is ColumnLayout {
  if (!layout || !Array.isArray(layout.keys)) return false;
  const { keys, cuts } = layout;
  return (keys.length === 2 || keys.length === 3) && keys[0] === key &&
    keys.every(k => typeof k === 'string' && /^[a-z0-9]{1,7}-[a-z0-9]{1,7}$/.test(k)) &&
    new Set(keys).size === keys.length && validCuts(keys.length, cuts);
}

/** Resolve at most three consecutive *structural* siblings, never subsections
 * with the same heading level elsewhere in the note. All methods share the
 * existing immutable outline and do no new parsing on clicks or resizes. */
export function columnSequence(data: Snapshot, start: Section, count: number): Section[] | undefined {
  if (count !== 2 && count !== 3) return;
  const { from } = sectionIndex(data);
  const first = from.get(start.from);
  if (!first?.title || first.key !== start.key) return;
  const group = [first];
  while (group.length < count) {
    const offset = group[group.length - 1].after;
    const next = offset === undefined ? undefined : from.get(offset);
    if (!next?.title) return;
    group.push(next);
  }
  return group;
}

export function columnOptions(data: Snapshot, pos: number): ColumnOption[] {
  const { from } = sectionIndex(data);
  const item = from.get(pos);
  if (!item?.title) return [];
  const options: ColumnOption[] = [];
  const push = (start: Section | undefined, count: 2 | 3) => {
    const group = start && columnSequence(data, start, count);
    if (group) options.push({ start: group[0], members: group.map(s => s.title!) });
  };
  const prev = item.before === undefined ? undefined : from.get(item.before);
  push(prev, 2);
  push(item, 2);
  push(item, 3);
  push(prev, 3);
  if (prev?.before !== undefined) push(from.get(prev.before), 3);
  return options;
}

export function childColumns(data: Snapshot, pos: number): ColumnOption | undefined {
  const { from } = sectionIndex(data);
  const first = from.get(pos)?.title?.kids.find(n => n.kind === 'heading');
  const start = first && from.get(first.from);
  if (!start) return;
  const group = columnSequence(data, start, 3) ?? columnSequence(data, start, 2);
  if (group) return { start, members: group.map(s => s.title!) };
}

/** Verify every saved member, not just the first. Inserting, removing or
 * reordering a peer leaves the source visible instead of hiding a new node. */
export function columnPlan(
  data: Snapshot, start: Section, layout: ColumnLayout, mobile: boolean, occupied: Set<string>,
): ColumnPlan | undefined {
  const group = columnSequence(data, start, layout.keys.length);
  if (!group || group.some((s, i) => s.key !== layout.keys[i])) return;
  const members = group.map(s => s.title!);
  if (mobile) {
    const first = members.length === 3 ? 50 : layout.cuts[0];
    return { members: members.slice(0, 2), cuts: [Math.max(40, Math.min(60, first))] };
  }
  let extra: Branch | undefined;
  if (members.length === 2) {
    const { from } = sectionIndex(data);
    for (const offset of [group[1].after, group[0].before]) {
      const next = offset === undefined ? undefined : from.get(offset);
      if (next?.title && !occupied.has(next.key)) {
        extra = next.title;
        break;
      }
    }
  }
  return { members, cuts: layout.cuts.slice(), extra };
}
