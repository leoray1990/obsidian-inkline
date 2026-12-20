import { blocks, type Edit, type Span, type Token } from './model';

export type Layout = 'left' | 'right' | 'row' | 'stack' | 'single';
export type Group = Span & {
  images: Token[];
  layout: Layout;
  /** Adjacent text is only joined to the picture on an explicit wrap action. */
  body?: Span;
  /** Inside the two emphasis marks, not including them. */
  caption?: Span;
};

const excluded = new Set([...blocks, 'html', 'comment', 'blockId', 'footInline']);
const imageFile = /^[^?#]*\.(?:png|jpe?g|gif|bmp|webp|avif|svg|apng|heic|heif|tiff?|ico)(?:[?#]|$)/i;
const otherFile = /^[^?#]*\.(?:pdf|mp[34]|mov|mkv|webm|ogg|wav|m4a|md|canvas|base)(?:[?#]|$)/i;
function photo(t: Token) {
  // Standard image URLs need not have a file extension. A wikilink without
  // an image extension usually refers to another note or a non-image embed.
  if (!t.target) return false;
  return t.kind === 'image' ? !otherFile.test(t.target) : t.kind === 'embed' && imageFile.test(t.target);
}

function raw(source: string, span: Span) {
  return source.slice(span.from, span.to);
}

// Moving the text to the beginning of a line must not create a list, title,
// code block, or other Markdown structure that was previously inline.
function safeBody(value: string) {
  return !/^(?:[ \t>#|]|[-+*](?:[ \t]|$)|\d+[.)](?:[ \t]|$)|[-=_*]{3,}$|~{3}|\x60{3}|\[[^\]]+\]:)/.test(value)
    && !/(?:\\|[ \t]{2})$|!\[/.test(value);
}

function pictureLine(source: string, line: Span, images: Token[]): Group | undefined {
  const a = images[0], b = images[images.length - 1];
  const left = source.slice(line.from, a.from);
  const right = source.slice(b.to, line.to);
  if (images.length > 1) {
    if (left || right.trim()) return;
    for (let i = 1; i < images.length; i++) {
      if (source.slice(images[i - 1].to, images[i].from).trim()) return;
    }
    return { from: a.from, to: b.to, images, layout: 'row' };
  }

  // A single separating space can hold the insertion point until the user
  // types. Never add a placeholder, hidden comment or custom layout marker.
  if (!left && (right.trim() || right === ' ')) {
    const body = { from: a.to + (right.match(/^[ \t]*/)?.[0].length ?? 0), to: line.to };
    if (safeBody(raw(source, body))) return { ...line, images, layout: 'left', body };
  } else if (!right && (left.trim() || left === ' ')) {
    // The separator is one ordinary space, not a non-breaking or CJK space
    // that the author may have included intentionally at the end of the text.
    const body = { from: line.from, to: a.from - (/[ \t]$/.test(left) ? 1 : 0) };
    if (safeBody(raw(source, body))) return { ...line, images, layout: 'right', body };
  } else if (!left && !right.trim()) {
    return { from: a.from, to: b.to, images, layout: 'single' };
  }
}

type Line = { picture?: Group; text?: Span; caption?: Span };

/** Tokens are already ordered outer-first by the editor's parser. Scan them
 * once. Each physical line is blank (null), ineligible (undefined), or has
 * a supported role. A blank paragraph separator is allowed between roles. */
function classify(source: string, tokens: Token[]) {
  const lines: (Line | null | undefined)[] = [];
  let cursor = 0, covered = 0, list = false;
  for (let from = 0; from < source.length; ) {
    const nl = source.indexOf('\n', from);
    let to = nl < 0 ? source.length : nl;
    if (source[to - 1] === '\r') to--;
    const line = { from, to }, value = raw(source, line);
    let blocked = covered > from, emphasis: Span | undefined, images: Token[] | undefined;
    while (cursor < tokens.length && tokens[cursor].from < to) {
      const t = tokens[cursor++];
      if (t.kind === 'list' || t.kind === 'task') list = true;
      if (t.to > to || excluded.has(t.kind)) blocked = true;
      if (t.kind === 'image' || t.kind === 'embed') {
        if (t.from < covered || !photo(t)) blocked = true;
        else (images ??= []).push(t);
      } else if (t.kind === 'italic' && t.mark === '*' && t.from === from && t.to === to) {
        emphasis = { from: t.start, to: t.end };
      }
      covered = Math.max(covered, t.to);
    }
    let entry: Line | null | undefined;
    if (!value.trim()) {
      list = false;
      if (!blocked) entry = null;
    } else if (!blocked && !list) {
      if (images) {
        const picture = pictureLine(source, line, images);
        if (picture) entry = { picture };
      } else if (emphasis) entry = { caption: emphasis, text: line };
      else if (safeBody(value)) entry = { text: line };
    }
    lines.push(entry);
    if (nl < 0) break;
    from = nl + 1;
  }
  return lines;
}

export function groups(source: string, tokens: Token[]): Group[] {
  if (!source.includes('![') || !tokens.some(photo)) return [];
  const out: Group[] = [], lines = classify(source, tokens);
  const neighbor = (i: number, d = 1) => i + (lines[i + d] === null ? 2 * d : d);
  for (let i = 0; i < lines.length; i++) {
    const g = lines[i]?.picture;
    if (!g) continue;
    const prev = neighbor(i, -1);
    // Repeated single-image paragraphs form a stack. A lead image wrapped
    // in text may have a second row of photos, as in the portable example.
    for (;;) {
      const j = neighbor(i), next = lines[j]?.picture;
      if (!next || next.body || g.layout === 'row') break;
      if (next.layout === 'row' && (!g.body || g.images.length > 1)) break;
      if (!g.body) g.layout = 'stack';
      for (const image of next.images) g.images.push(image);
      g.to = next.to;
      i = j;
      if (next.layout === 'row') break;
    }
    const after = neighbor(i);
    const caption = lines[after]?.caption;
    if (caption) {
      g.caption = caption;
      g.to = caption.to + 1;
    }
    // Do not split a multi-line paragraph, share text between galleries,
    // or borrow text across a caption or another intervening block.
    const previous = out[out.length - 1];
    const before = !lines[prev - 1]?.text && lines[prev]?.text;
    const following = !lines[after + 1]?.text && lines[after]?.text;
    if (!g.body && before && (!previous || previous.to <= before.from)) {
      g.from = before.from;
      g.body = before;
    } else if (!g.body && !caption && following) {
      g.body = following;
      g.to = following.to;
    }
    out.push(g);
  }
  return out;
}

function check(source: string, g: Group) {
  let end = g.from;
  if (g.from < 0 || g.to > source.length || !g.images.length) throw Error('请重新选择图片。');
  for (const t of g.images) {
    if (t.from < end || t.to > g.to || !source.startsWith('![', t.from)) throw Error('图片位置已改变。');
    end = t.to;
  }
}

function paragraph(source: string) {
  return source.includes('\r\n') ? '\r\n\r\n' : '\n\n';
}

export function layoutEdit(source: string, g: Group, layout: Layout): Edit[] {
  check(source, g);
  if (layout === g.layout) return [];
  const pictures = g.images.map(t => raw(source, t));
  const wrap = layout === 'left' || layout === 'right';
  const wasWrapped = g.layout === 'left' || g.layout === 'right';
  const body = g.body ? raw(source, g.body) : '';
  const separator = paragraph(source);
  let from = g.images[0].from, to = g.images[g.images.length - 1].to;
  if (g.body && (wrap || wasWrapped)) {
    from = Math.min(from, g.body.from);
    to = Math.max(to, g.body.to);
  }
  let insert: string;
  if (wrap) {
    insert = layout === 'left' ? pictures[0] + ' ' + body : body + ' ' + pictures[0];
    if (pictures.length > 1) insert += separator + pictures.slice(1).join(' ');
  } else {
    if (layout === 'single' && pictures.length > 1) throw Error('请选择单张图片。');
    insert = pictures.join(layout === 'row' ? ' ' : separator);
    if (wasWrapped && body) insert = body + separator + insert;
  }
  return insert === source.slice(from, to) ? [] : [{ from, to, insert }];
}

/** Replace only the references being moved. Existing URLs, repeated images,
 * titles, per-image widths, paragraph whitespace and captions are preserved. */
export function orderEdit(source: string, g: Group, order: number[]): Edit[] {
  check(source, g);
  if (
    order.length !== g.images.length ||
    new Set(order).size !== order.length ||
    Array.from(order).some(i => !Number.isInteger(i) || i < 0 || i >= order.length)
  ) {
    throw Error('图片顺序已改变，请重新排序。');
  }
  const edits: Edit[] = [];
  g.images.forEach((t, i) => {
    const insert = raw(source, g.images[order[i]]);
    if (insert !== raw(source, t)) edits.push({ from: t.from, to: t.to, insert });
  });
  return edits;
}

function encode(text: string) {
  return text.replace(/[\\[\]*_~<>!&#\x60$^|=%]/g, '\\$&');
}

function decode(text: string) {
  return text.replace(/\\([\\[\]*_~<>!&#\x60$^|=%])/g, '$1');
}

export function captionText(source: string, g: Group) {
  return g.caption ? decode(raw(source, g.caption)) : '';
}

export function altText(source: string, t: Token) {
  if (t.kind === 'image') return decode(source.slice(t.start, t.end));
  return t.start > t.from + 3 ? source.slice(t.start, t.end) : '';
}

export function labelEdit(source: string, g: Group, index: number, alt: string, caption: string): Edit[] {
  check(source, g);
  const t = g.images[index];
  if (!t) throw Error('请选择要编辑的图片。');
  if (/[\r\n]/.test(alt + caption)) throw Error('替代文字和图注请使用单行文字。');
  const edits: Edit[] = [];
  if (altText(source, t) !== alt) {
    if (t.kind === 'embed') {
      if (t.size) throw Error('带尺寸的双链图片无法同时设置别名，可改用图注。');
      if (/[[\]|]/.test(alt) || /^\d+(?:x\d+)?$/.test(alt) || source.slice(t.start, t.end).includes('|'))
        throw Error('双链图片的别名不能包含方括号、竖线或使用尺寸格式。');
      edits.push({ from: t.from + 3 + t.target!.length, to: t.to - 2, insert: alt ? '|' + alt : '' });
    } else {
      if (/\|\d+(?:x\d+)?$/.test(alt)) throw Error('替代文字末尾不能使用图片尺寸格式。');
      edits.push({ from: t.start, to: t.end, insert: encode(alt) });
    }
  }
  caption = caption.trim();
  if (captionText(source, g) !== caption) {
    const last = g.images[g.images.length - 1];
    const end = g.layout === 'left' ? Math.max(last.to, g.body!.to) : last.to;
    if (g.caption) {
      edits.push(caption
        ? { ...g.caption, insert: encode(caption) }
        : { from: end, to: g.caption.to + 1, insert: '' });
    } else if (caption) {
      edits.push({ from: end, to: end, insert: paragraph(source) + '*' + encode(caption) + '*' });
    }
  }
  return edits;
}
