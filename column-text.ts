import { looks, type Span, type Token } from './model';
import { visibleText } from './section-text';

/** Project existing character ranges onto the editable text without running a
 * Markdown renderer for every paragraph. Only text nodes carry user data. */
export function styleField(el: HTMLElement, source: string, tokens: Token[], span: Span) {
  const { label, parts, inline } = visibleText(source, tokens, span);
  if (!inline.length) {
    el.textContent = label;
    return label;
  }
  const doc = el.ownerDocument;
  const fragment = doc.createDocumentFragment();
  // The parser sorts outer nodes before nested ones. Walk boundaries once,
  // maintaining only the styles that overlap the current visible run.
  const marks = inline.filter(t => looks.includes(t.kind) ||
    t.kind === 'link' || t.kind === 'url' || t.kind === 'wiki' || t.kind === 'tag');
  marks.sort((a, b) => a.start - b.start);
  let i = 0;
  const active: Token[] = [];
  for (const part of parts) {
    for (let at = part.from; at < part.to;) {
      while (i < marks.length && marks[i].start <= at) active.push(marks[i++]);
      let end = Math.min(part.to, marks[i]?.start ?? part.to);
      for (let j = active.length - 1; j >= 0; j--) {
        if (active[j].end <= at) active.splice(j, 1);
        else end = Math.min(end, active[j].end);
      }
      const text = source.slice(at, end);
      if (active.length) {
        const node = doc.createElement('span');
        node.className = active.map(t => 'inkline-' + t.kind).join(' ');
        node.textContent = text;
        fragment.append(node);
      } else fragment.append(text);
      at = end;
    }
  }
  el.replaceChildren(fragment);
  return label;
}
