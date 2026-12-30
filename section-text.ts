import { looks, type Edit, type Span, type Token } from './model';
import { update } from './edits';

/** The text shown in a node is a projection. Keep a short list of source
 * spans rather than allocating an offset table per character. */
export function visibleText(source: string, tokens: Token[], span: Span, replace?: (t: Token) => string | undefined) {
  let lo = 0, hi = tokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tokens[mid].from < span.from) lo = mid + 1;
    else hi = mid;
  }
  const hidden: (Span & { insert?: string })[] = [], inline: Token[] = [];
  for (let i = lo; i < tokens.length && tokens[i].from < span.to; i++) {
    const t = tokens[i];
    if (t.to > span.to || t.kind === 'list' || t.kind === 'task' || t.kind === 'heading') continue;
    const insert = replace?.(t);
    if (insert !== undefined) hidden.push({ from: t.from, to: t.to, insert });
    else if (['blockId', 'comment', 'html'].includes(t.kind)) hidden.push(t);
    else {
      inline.push(t);
      hidden.push(...t.hide);
    }
  }
  const parts: (Span & { insert?: string })[] = [];
  let at = span.from;
  for (const h of hidden.sort((a, b) => a.from - b.from)) {
    if (h.from > at) parts.push({ from: at, to: h.from });
    if (h.from >= at && h.insert) parts.push(h);
    at = Math.max(at, h.to);
  }
  if (at < span.to || !hidden.length) parts.push({ from: at, to: span.to });
  const label = parts.map(p => p.insert ?? source.slice(p.from, p.to)).join('');
  return { label, parts, inline };
}

/** Modify only the changed part of a label. A nested link's destination,
 * emphasis markers and the list's checkbox are never regenerated. */
export function fieldChange(source: string, tokens: Token[], span: Span, value: string): Edit[] {
  const { label, parts, inline } = visibleText(source, tokens, span);
  if (label === value) return [];
  if (!value.trim() || /[\r\n]/.test(value)) throw Error('节点需要保留一行文字。');
  let from = 0, end = label.length, stop = value.length;
  while (from < end && from < stop && value[from] === label[from]) from++;
  while (from < end && from < stop && value[stop - 1] === label[end - 1]) { stop--; end--; }
  let index = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const next = index + p.to - p.from;
    // At the start of a styled word, keep its newly typed prefix inside
    // the markers. Do not extend a link target into adjacent plain text.
    if (from === next && end === next && parts[i + 1] &&
        inline.some(t => looks.includes(t.kind) && t.start === parts[i + 1].from)) {
      index = next;
      continue;
    }
    if (from >= index && end <= next) {
      const edit = { from: p.from + from - index, to: p.from + end - index, insert: value.slice(from, stop) };
      // Aliases are labels. Editing an unaliased wikilink must not rename
      // the destination. Delegate all link escaping to the main editor.
      const link = inline.find(t => (t.kind === 'wiki' || t.kind === 'link' || t.kind === 'url' ||
        t.kind === 'image' || t.kind === 'embed') && t.start <= edit.from && t.end >= edit.to);
      if (link) {
        if (link.kind === 'embed' && (link.size || link.start === link.from + 3))
          throw Error('请在原文中编辑附件。');
        const text = source.slice(link.start, edit.from) + edit.insert + source.slice(edit.to, link.end);
        if (inline.some(t => t !== link && t.from >= link.start && t.to <= link.end))
          throw Error('请在原文中修改带格式的链接。');
        return update(source, tokens, link, 'edit', { text });
      }
      return [edit];
    }
    index = next;
  }
  throw Error('修改跨越了不同格式。请分别编辑，或切换到原文。');
}
