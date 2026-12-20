import type { Span, Token } from './model';
import type { ParsedDocument } from './parser';

/** All offsets belong to the original Markdown snapshot. from/to own whole
 * lines including descendants, start/end only the node's editable text. */
export interface Branch extends Span {
  kind: 'heading' | 'task' | 'list' | 'body' | 'image' | 'block';
  start: number;
  end: number;
  kids: Branch[];
  token?: Token;
  level?: number;
  inline?: Token[];
}

export interface Run extends Span {
  items: Branch[];
}

export interface Outline {
  /** Document order, with the same nodes linked through their parents' kids. */
  headings: Branch[];
  /** Each top-level Markdown list appears once, even when it has sublists. */
  lists: Run[];
}

type Grammar = Pick<ParsedDocument, 'tree' | 'skip'>;
type ListBounds = { itemEnd: number; listEnd: number };

/** ListMark tokens cover a single line. Use the existing syntax tree to
 * disambiguate continuation paragraphs, loose lists and variable indents.
 * Skip inline syntax, quoted lists and tables entirely in this walk. */
function bounds({ tree, skip }: Grammar) {
  const entries = new Map<number, ListBounds>();
  const fences = new Map<number, number>();
  let listEnd = 0, itemEnd = 0;
  tree.iterate({
    enter(n) {
      switch (n.name) {
        case 'Document': return;
        case 'OrderedList':
        case 'BulletList':
          // A nested list ends no later than its outermost list.
          listEnd = Math.max(listEnd, skip + n.to);
          return;
        case 'ListItem':
          itemEnd = skip + n.to;
          return;
        case 'ListMark':
          entries.set(skip + n.from, { itemEnd, listEnd });
          break;
        case 'FencedCode':
          // An unfinished fence deliberately has no editable Token.
          fences.set(skip + n.from, skip + n.to);
          break;
      }
      return false;
    },
  });
  return { entries, fences };
}

function lineEnd(source: string, pos: number) {
  const end = source.indexOf('\n', pos);
  return end < 0 ? source.length : end;
}

function isImage(t: Token) {
  return t.kind === 'image' ||
    (t.kind === 'embed' && /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)(?:[#?]|$)/i.test(t.target ?? ''));
}

const nativeBlocks = new Set([
  'table', 'fence', 'rule', 'quote', 'callout', 'footDef', 'mathBlock', 'comment', 'html', 'embed',
]);

/** Walk physical lines alongside the outer-first token stream. Closing a
 * branch at the previous nonblank line leaves sibling separators untouched.
 * No source reparse and no ancestor walk for every line of a long outline. */
export function outline(source: string, tokens: Token[], parsed?: Grammar): Outline {
  const headings: Branch[] = [], lists: Run[] = [];
  const sections: Branch[] = [];
  const parents: { node: Branch; indent: number; limit?: number }[] = [];
  const grammar = parsed && bounds(parsed);
  let run: Run | undefined, family: string | number | undefined;
  let previous = 0, index = 0;
  const closeSection = (level: number) => {
    while (sections.length && sections[sections.length - 1].level! >= level)
      sections.pop()!.to = previous;
  };
  for (let from = 0, to = 0; from < source.length; from = to + 1) {
    to = lineEnd(source, from);
    let start = from, end = to;
    while (start < to && (source[start] === ' ' || source[start] === '\t')) start++;
    while (end > start && /[ \t\r]/.test(source[end - 1])) end--;
    if (start >= end) continue;

    while (index < tokens.length && tokens[index].from < from) index++;
    const first = tokens[index]?.from <= start ? tokens[index] : undefined;
    if (first?.kind === 'frontmatter') {
      to = lineEnd(source, first.to);
      continue;
    }
    let spanning: Token | undefined;
    for (let i = index; i < tokens.length && tokens[i].from < to; i++) {
      const t = tokens[i];
      if (t.to > to) {
        spanning ??= t;
        // HardBreak and some containers include their final newline.
        // Never consume the entire next line for a half-open range.
        to = lineEnd(source, t.to - 1);
      }
    }
    const fence = grammar?.fences.get(start);
    if (fence !== undefined && fence > to) {
      to = lineEnd(source, fence - 1);
      while (to > from && source[to - 1] === '\n') to--;
    }
    const indent = start - from;
    while (parents.length) {
      const parent = parents[parents.length - 1];
      if (parent.limit !== undefined ? from < parent.limit : indent > parent.indent) break;
      parents.pop()!.node.to = previous;
    }
    const parent = parents.length ? parents[parents.length - 1].node : undefined;
    // An empty ATX heading has no editable token but still ends the
    // preceding section. Do not claim its children for the preceding tab.
    // Closing hashes can also be the only content, e.g. "##  ###".
    const emptyHeading = !parent && !first && source[start] === '#' &&
      /^(#{1,6})(?:[ \t]+#+)?$/.exec(source.slice(start, end));
    if (emptyHeading) closeSection(emptyHeading[1].length);
    let node: Branch;
    if (first?.kind === 'heading' && !parent) {
      const level = first.level!;
      closeSection(level);
      node = { kind: 'heading', from, to, start: first.start, end: first.end, token: first, level, kids: [] };
      headings.push(node);
      run = undefined;
    } else if ((first?.kind === 'list' || first?.kind === 'task') && !spanning) {
      const limit = grammar?.entries.get(first.from);
      node = { kind: first.kind, from, to, start: first.start, end: first.end, token: first, kids: [] };
      if (!parent) {
        // Token-only callers can still separate e.g. numbered and bullet lists.
        const key = limit?.listEnd ?? (/^\d/.test(source[first.from]) ? 'ordered' : source[first.from]);
        if (!run || family !== key) {
          family = key;
          lists.push(run = { from, to, items: [] });
        }
        run.items.push(node);
      }
      parents.push({ node, indent, limit: limit?.itemEnd });
    } else {
      if (!parent) run = undefined;
      if (first && first.to >= end && isImage(first) && !spanning) {
        node = { kind: 'image', from, to, start: first.start, end: first.end, token: first, kids: [] };
      } else if (spanning || fence !== undefined || emptyHeading || first?.kind === 'heading' ||
          (first && nativeBlocks.has(first.kind) && first.to >= end)) {
        node = { kind: 'block', from, to, start, end: to, token: spanning ?? first, kids: [] };
      } else {
        node = { kind: 'body', from, to, start, end, kids: [] };
      }
    }
    if (node.kind === 'task' || node.kind === 'list') {
      for (let i = index; i < tokens.length && tokens[i].from < node.end; i++) {
        const t = tokens[i];
        if (t !== node.token && t.from >= node.start && t.to <= node.end) (node.inline ??= []).push(t);
      }
    }
    (parent ?? sections[sections.length - 1])?.kids.push(node);
    if (node.kind === 'heading') sections.push(node);
    if (run) run.to = to;
    previous = to;
  }
  for (const { node } of parents) node.to = previous;
  closeSection(1);
  return { headings, lists };
}

/** Match a literal delimiter (including its spaces) once, outside protected
 * Markdown. Editing either side must not separate a link from its target or
 * cut a pair of formatting markers in half. Unmatched items stay ordinary. */
export function splitEntry(source: string, item: Branch, sep: string): { label: Span; body: Span } | undefined {
  if ((item.kind !== 'list' && item.kind !== 'task') || !sep || /[\r\n]/.test(sep)) return;
  const { start, end, inline } = item;
  // Search only this item, even when no item in a large list matches.
  const text = source.slice(start, end);
  let i = 0, pos = 0;
  while ((pos = text.indexOf(sep, pos)) >= 0) {
    const from = start + pos, to = from + sep.length;
    while (inline && i < inline.length && inline[i].to <= from) i++;
    const inner = inline?.[i];
    if (inner && inner.from < to) {
      pos = inner.to - start;
      continue;
    }
    let back = pos;
    while (back > 0 && text[back - 1] === '\\') back--;
    if ((pos - back) % 2) {
      pos++;
      continue;
    }
    if (!text.slice(0, pos).trim() || !source.slice(to, end).trim()) return;
    return { label: { from: start, to: from }, body: { from: to, to: end } };
  }
}
