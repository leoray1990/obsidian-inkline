import { parser, Table, InlineContext, type DelimiterType } from '@lezer/markdown';
import { TreeFragment, type Tree, type ChangedRange } from '@lezer/common';
import type { ChangeDesc } from '@codemirror/state';
import type { Kind, Span, Token } from './model';

// The bundled grammar runs identically on mobile and desktop. Obsidian's
// extensions participate in inline parsing, so code, escapes and link
// destinations have precedence over punctuation that happens to look styled.
const highlight = { resolve: 'InkHighlight' };
const strike = { resolve: 'InkStrike' };
const htmlPairs: Record<string, DelimiterType> = {
  u: { resolve: 'InkUnderline' },
  del: { resolve: 'InkStrike' },
  s: { resolve: 'InkStrike' },
  strong: { resolve: 'InkStrong' },
  b: { resolve: 'InkStrong' },
  em: { resolve: 'InkItalic' },
  i: { resolve: 'InkItalic' },
};
const tagRE = /#[\p{L}\p{M}\p{N}_/-]+/uy;
const wikiRE = /!?\[\[[^\n\[\]]+\]\]/y;
const footRE = /\[\^[^\s\[\]]+\](?!\()/y;
const blockIdRE = /\^[A-Za-z0-9-]+(?=[ \t]*$)/my;
const pairRE = /<\/?(?:u|del|s|strong|b|em|i)>/iy;
const urlRE =
  /(?:(?:https?|obsidian|file|ftp):\/\/|mailto:|www\.)[^\s<>\[\]"'。，、！？；：（）【】「」《》]+/iy;
const emailRE = /[\w.+-]{1,96}@[\w.-]+\.[a-z]{2,}/iy;

function at(re: RegExp, text: string, pos: number): string {
  re.lastIndex = pos;
  return re.exec(text)?.[0] ?? '';
}
function escaped(text: string, pos: number) {
  let count = 0;
  while (text[--pos] === '\\') count++;
  return count % 2 !== 0;
}
function closing(text: string, mark: string, from: number) {
  for (let p = text.indexOf(mark, from); p >= 0; p = text.indexOf(mark, p + 1)) {
    if (!escaped(text, p)) return p;
  }
  return -1;
}

function obsidianInline(cx: InlineContext, next: number, pos: number): number {
  // Every custom opener is ASCII. Let Lezer consume Chinese text directly,
  // while delimiters, Unicode tag bodies and CJK emphasis edges still use
  // their existing rules below.
  if (next > 127) return -1;
  const { text, offset } = cx;
  const i = pos - offset,
    ch = text[i],
    after = text[i + 1],
    before = text[i - 1];
  const emit = (name: string, size: number) => (size ? cx.addElement(cx.elt(name, pos, pos + size)) : -1);
  // Chinese text has no word spaces around a link or punctuation. Give
  // these runs to the grammar's normal emphasis matcher with non-space
  // edges, preserving its escaping and *** nesting rules.
  if (ch === '*' || ch === '_') {
    let j = i + 1;
    while (text[j] === ch) j++;
    const edge = text[j];
    if (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test((before || '') + (edge || ''))) {
      return cx.addDelimiter(
        ch === '*' ? InlineContext.emphasisAsterisk : InlineContext.emphasisUnderscore,
        pos,
        offset + j,
        !!edge && !/\s/.test(edge),
        !!before && !/\s/.test(before),
      );
    }
    return -1;
  }
  if ((ch === '=' || ch === '~') && after === ch && text[i + 2] !== ch && before !== ch) {
    return cx.addDelimiter(
      ch === '=' ? highlight : strike,
      pos,
      pos + 2,
      !!text[i + 2] && !/\s/.test(text[i + 2]),
      !!before && !/\s/.test(before),
    );
  }
  if (next === 60) {
    const tag = at(pairRE, text, i);
    if (!tag) return -1;
    const close = after === '/';
    const delim = htmlPairs[tag.slice(close ? 2 : 1, -1).toLowerCase()];
    return cx.addDelimiter(delim, pos, pos + tag.length, !close, close);
  }
  if ((ch === '[' && after === '[') || (ch === '!' && after === '[' && text[i + 2] === '[')) {
    return emit('InkWiki', at(wikiRE, text, i).length);
  }
  if (ch === '[' && after === '^') return emit('InkFoot', at(footRE, text, i).length);
  if (ch === '^' && after === '[') {
    let depth = 1;
    for (let j = i + 2; j < text.length && text[j] !== '\n'; j++) {
      if (text[j] === '\\') j++;
      else if (text[j] === '[') depth++;
      else if (text[j] === ']' && !--depth) return emit('InkInlineFoot', j - i + 1);
    }
    return -1;
  }
  if ((ch === '^' || ch === '#') && (!before || /\s/.test(before))) {
    if (ch === '^') return emit('InkBlockId', at(blockIdRE, text, i).length);
    const tag = at(tagRE, text, i);
    if (tag && !/^#\d+$/.test(tag)) return emit('InkTag', tag.length);
  }
  if ((ch === '$' || ch === '%') && after === ch) {
    const end = closing(text, ch + ch, i + 2);
    // A blank line can divide a display equation or comment into separate
    // leaf blocks. Its actual end is resolved against the full note below.
    if (end < 0) return emit('InkOpen', 2);
    if (end > i + 2) return emit(ch === '%' ? 'InkComment' : 'InkDisplay', end + 2 - i);
    return -1;
  }
  if (ch === '$' && after && !/\s/.test(after) && before !== '$') {
    for (let j = i + 1; j < text.length && text[j] !== '\n'; j++) {
      if (text[j] === '\\') j++;
      else if (text[j] === '$') {
        if (j > i + 1 && !/\s/.test(text[j - 1]) && !/[\d$]/.test(text[j + 1] || '')) {
          return emit('InkMath', j - i + 1);
        }
        break;
      }
    }
  }
  if ((!before || !/[\w.+-]/.test(before)) && /[\w]/.test(ch)) {
    let raw = at(urlRE, text, i) || at(emailRE, text, i);
    if (raw) {
      // Keep URL-safe suffixes such as base64 padding or underscores
      // unless they actually close a surrounding style.
      let end = raw.length;
      for (;;) {
        if (/[.,;:!?]/.test(raw[end - 1])) {
          end--;
          continue;
        }
        const last = raw[end - 1];
        const style =
          last === '='
            ? highlight
            : last === '~'
              ? strike
              : last === '*'
                ? InlineContext.emphasisAsterisk
                : last === '_'
                  ? InlineContext.emphasisUnderscore
                  : null;
        if (!style) break;
        const idx = cx.findOpeningDelimiter(style);
        const opening = idx == null ? null : cx.getDelimiterAt(idx);
        if (!opening) break;
        const n = opening.to - opening.from;
        if (!raw.slice(0, end).endsWith(last.repeat(n))) break;
        end -= n;
        if (raw[end - 1] === last) break;
      }
      raw = raw.slice(0, end);
      const excess = (raw.match(/\)/g)?.length || 0) - (raw.match(/\(/g)?.length || 0);
      for (let count = 0; count < excess && raw.endsWith(')'); count++) raw = raw.slice(0, -1);
      return emit('InkURL', raw.length);
    }
  }
  return -1;
}

const md = parser.configure([
  Table,
  {
    remove: ['LinkReference'],
    defineNodes: [
      'InkHighlight',
      'InkStrike',
      'InkUnderline',
      'InkStrong',
      'InkItalic',
      'InkWiki',
      'InkFoot',
      'InkInlineFoot',
      'InkBlockId',
      'InkTag',
      'InkOpen',
      'InkDisplay',
      'InkComment',
      'InkMath',
      'InkURL',
    ],
    parseInline: [{ name: 'InkInline', before: 'HTMLTag', parse: obsidianInline }],
  },
]);

function token(kind: Kind, from: number, to: number, start = from, end = to): Token {
  const hide: Span[] = [];
  if (from < start) hide.push({ from, to: start });
  if (end < to) hide.push({ from: end, to });
  return { kind, from, to, start, end, hide };
}

function lineEnd(source: string, pos: number): number {
  const nl = source.indexOf('\n', pos);
  return nl < 0 ? source.length : nl;
}
function skipBlank(s: string, pos: number) {
  while (s[pos] === ' ' || s[pos] === '\t') pos++;
  return pos;
}

function wiki(source: string, from: number, to: number): Token | null {
  const embedded = source[from] === '!';
  const a = from + (embedded ? 3 : 2),
    b = to - 2;
  const body = source.slice(a, b);
  // Obsidian requires the alias/size pipe to be escaped inside tables.
  const split = /\\?\|/.exec(body);
  const target = split ? body.slice(0, split.index) : body;
  if (!target.trim()) return null;
  const tail = split ? body.slice(split.index + split[0].length) : '';
  const size = embedded && /^\d+(?:x\d+)?$/.test(tail) ? tail : undefined;
  const alias = tail && !size;
  return {
    ...token(
      embedded ? 'embed' : 'wiki',
      from,
      to,
      alias ? b - tail.length : a,
      alias ? b : a + target.length,
    ),
    target,
    size,
  };
}

function quoteToken(source: string, from: number, to: number): Token {
  const top = source.slice(from, Math.min(lineEnd(source, from), to));
  const call = /^>[ \t]*\[!([^\]\s]+)\][+-]?[ \t]*/.exec(top);
  const start = call ? from + call[0].length : from + (/^>[ \t]?/.exec(top)?.[0].length ?? 1);
  const item = token(call ? 'callout' : 'quote', from, to, start, to);
  if (call) {
    item.mark = call[1].split('|', 1)[0];
    item.title = top.slice(call[0].length);
  }
  const depth = source.slice(source.lastIndexOf('\n', from - 1) + 1, from).match(/>/g)?.length ?? 0;
  for (let p = from + top.length + 1; p < to; p = lineEnd(source, p) + 1) {
    let q = skipBlank(source, p);
    for (let i = 0; i < depth && source[q] === '>'; i++) q = skipBlank(source, q + 1);
    if (source[q] !== '>') continue;
    item.hide.push({ from: q, to: q + (/[\t ]/.test(source[q + 1] || '') ? 2 : 1) });
  }
  return item;
}

function footnote(s: string, from: number, to: number): Token {
  const target = s.slice(from + 2, to - 1);
  const isDef = s[to] === ':' && /^ {0,3}$/.test(s.slice(s.lastIndexOf('\n', from - 1) + 1, from));
  if (!isDef) return { ...token('foot', from, to, from + 2, to - 1), target };
  const start = skipBlank(s, to + 1);
  let end = lineEnd(s, start);
  for (let p = end + 1; p < s.length; ) {
    const rowEnd = lineEnd(s, p);
    const row = s.slice(p, rowEnd);
    if (row.trim()) {
      if (!/^(?: {2}|\t)/.test(row)) break;
      end = rowEnd;
    }
    p = rowEnd + 1;
  }
  return { ...token('footDef', from, end, start, end), target };
}

const simple: Record<string, Kind> = {
  StrongEmphasis: 'bold',
  Emphasis: 'italic',
  InkHighlight: 'highlight',
  InkStrike: 'strike',
  InkUnderline: 'underline',
  InkStrong: 'bold',
  InkItalic: 'italic',
  InlineCode: 'code',
  InkMath: 'math',
  InkDisplay: 'mathBlock',
  InkComment: 'comment',
  InkInlineFoot: 'footInline',
};

function pair(s: string, node: string, from: number, to: number): Token | null {
  const kind = simple[node];
  const n =
    s[from] === '<'
      ? s.indexOf('>', from) + 1 - from
      : kind === 'code'
        ? /^\x60+/.exec(s.slice(from, to))![0].length
        : kind === 'italic' || kind === 'math'
          ? 1
          : 2;
  const mark = s.slice(from, from + n);
  let start = from + n,
    end = to - (mark[0] === '<' ? n + 1 : kind === 'footInline' ? 1 : n);
  if (kind === 'mathBlock') {
    if (s[start] === '\n') start++;
    if (s[end - 1] === '\n') end--;
  } else if (kind === 'code' && s[start] === ' ' && s[end - 1] === ' ' && s.slice(start, end).trim()) {
    start++;
    end--;
  }
  const color =
    kind === 'highlight' ? /^(🔴|🟠|🟡|🟢|🔵|🟣)/u.exec(s.slice(start, start + 2))?.[0] : undefined;
  if (color) start += color.length;
  if (start >= end) return null;
  return { ...token(kind, from, to, start, end), mark, color };
}

/** Return nested, outer-first tokens; no syntax is inferred for incomplete pairs. */
export function parse(source: string): Token[] {
  return parseDocument(source).tokens;
}

export type ParsedDocument = { tree: Tree; skip: number; tokens: Token[] };

/** Reuse only grammar nodes for the exact predecessor of this transaction.
 * Positions in Lezer exclude YAML. Recompute all tokens and cross-block pairs
 * using the new source: their labels, spans and hide ranges are absolute. */
export function parseDocument(source: string, prior?: ParsedDocument, changes?: ChangeDesc): ParsedDocument {
  const out: Token[] = [];
  const front = /^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\n)??(?:---|\.\.\.)[ \t]*\r?(?=\n|$)/.exec(source);
  const skip = front?.[0].length || 0;
  if (front)
    out.push(
      token(
        'frontmatter',
        0,
        skip,
        source.indexOf('\n') + 1,
        Math.max(source.indexOf('\n') + 1, source.lastIndexOf('\n', skip - 1)),
      ),
    );
  let fragments: readonly TreeFragment[] | undefined;
  if (
    prior &&
    changes &&
    prior.skip === skip &&
    prior.tree.length + skip === changes.length &&
    source.length === changes.newLength
  ) {
    const ranges: ChangedRange[] = [];
    changes.iterChangedRanges((a, b, c, d) => {
      ranges.push({ fromA: a - skip, toA: b - skip, fromB: c - skip, toB: d - skip });
    });
    if (ranges.length && ranges[0].fromA >= 0 && ranges[0].fromB >= 0) {
      fragments = TreeFragment.applyChanges(TreeFragment.addTree(prior.tree), ranges);
    }
  }
  const tree = md.parse(source.slice(skip), fragments);
  const open = new Map<string, { from: number; index: number }>();
  tree.iterate({
    enter(ref) {
      const name = ref.name,
        from = skip + ref.from,
        to = skip + ref.to;
      if (simple[name]) {
        const value = pair(source, name, from, to);
        if (value) out.push(value);
        return;
      }
      switch (name) {
        case 'InkOpen': {
          const mark = source.slice(from, to),
            prev = open.get(mark);
          if (prev) {
            // Match parser events only: a literal $$ / %% inside code must
            // never close an earlier, still unfinished block.
            const value = pair(source, mark === '$$' ? 'InkDisplay' : 'InkComment', prev.from, to);
            if (value) {
              out.length = prev.index;
              out.push(value);
            }
            for (const [symbol, v] of open) if (v.from >= prev.from) open.delete(symbol);
          } else {
            open.set(mark, { from, index: out.length });
          }
          break;
        }
        case 'InkWiki': {
          const value = wiki(source, from, to);
          if (value) out.push(value);
          break;
        }
        case 'InkFoot':
          out.push(footnote(source, from, to));
          break;
        case 'InkTag':
        case 'InkBlockId':
          out.push({
            ...token(name === 'InkTag' ? 'tag' : 'blockId', from, to, from + 1, to),
            target: source.slice(from + 1, to),
          });
          break;
        case 'Escape':
          out.push(token('escape', from, to, from + 1, to));
          break;
        case 'HardBreak':
          if (source[from] === '\\') out.push(token('escape', from, to, from + 1, to));
          break;
        case 'InkURL':
        case 'Autolink': {
          if (ref.node.parent?.name === 'Link' || ref.node.parent?.name === 'Image') break;
          const size = name === 'Autolink' ? 1 : 0;
          out.push({
            ...token('url', from, to, from + size, to - size),
            target: source.slice(from + size, to - size),
          });
          break;
        }
        case 'Link':
        case 'Image': {
          const image = name === 'Image',
            marks = ref.node.getChildren('LinkMark');
          if (marks.length !== 4) break; // a bare [bracketed phrase] need not be a link
          const dest = ref.node.getChildren('URL').find((v) => v.from >= marks[2].to);
          const title = ref.node.getChild('LinkTitle');
          let a = skip + marks[0].to,
            b = skip + marks[1].from;
          const target = dest
            ? source.slice(skip + dest.from, skip + dest.to).replace(/^<([\s\S]*)>$/, '$1')
            : '';
          const size = image ? /\\?\|(\d+(?:x\d+)?)$/.exec(source.slice(a, b)) : null;
          if (size) b -= size[0].length;
          const item = token(image ? 'image' : 'link', from, to, a, b);
          item.target = target;
          if (title) item.title = source.slice(skip + title.from + 1, skip + title.to - 1);
          if (size) item.size = size[1];
          out.push(item);
          if (image) return false;
          break;
        }
        case 'ListMark': {
          const end = lineEnd(source, to),
            body = skipBlank(source, to);
          const isTask = /^\[([^\]\n])\](?=[ \t\n]|$)/.exec(source.slice(body, body + 4));
          const start = isTask ? skipBlank(source, body + 3) : body;
          const mark = isTask ? isTask[1] : source.slice(from, to);
          out.push({ ...token(isTask ? 'task' : 'list', from, end, start, end), mark });
          break;
        }
        case 'Blockquote':
          out.push(quoteToken(source, from, to));
          break;
        case 'ATXHeading1':
        case 'ATXHeading2':
        case 'ATXHeading3':
        case 'ATXHeading4':
        case 'ATXHeading5':
        case 'ATXHeading6': {
          const marks = ref.node.getChildren('HeaderMark'),
            start = skipBlank(source, skip + marks[0].to);
          let end = marks.length > 1 ? skip + marks[1].from : to;
          while (end > start && /[ \t]/.test(source[end - 1])) end--;
          if (end > start)
            out.push({
              ...token('heading', from, to, start, end),
              level: Number(name.slice(-1)),
              mark: source.slice(from, skip + marks[0].to),
            });
          break;
        }
        case 'SetextHeading1':
        case 'SetextHeading2': {
          const end = source.lastIndexOf('\n', skip + ref.node.getChild('HeaderMark')!.from);
          if (end > from)
            out.push({
              ...token('heading', from, to, from, end),
              level: Number(name.slice(-1)),
              mark: source.slice(end + 1, to),
            });
          break;
        }
        case 'HorizontalRule':
          out.push(token('rule', from, to));
          break;
        case 'Table': {
          let end = to;
          for (const row of ref.node.getChildren('TableRow')) {
            if (!row.getChild('TableDelimiter')) {
              end = skip + row.from - 1;
              break;
            }
          }
          out.push(token('table', from, end));
          break;
        }
        case 'FencedCode': {
          const marks = ref.node.getChildren('CodeMark');
          if (marks.length < 2) return false;
          const start = lineEnd(source, from) + 1,
            end = Math.max(start, source.lastIndexOf('\n', skip + marks[1].from));
          const lang = source
            .slice(skip + marks[0].to, start - 1)
            .trim()
            .split(/\s+/, 1)[0];
          out.push({
            ...token('fence', from, to, start, end),
            mark: source.slice(from, skip + marks[0].to),
            lang,
          });
          return false;
        }
        case 'CodeBlock': {
          const line = source.lastIndexOf('\n', from - 1) + 1;
          if (/^(?: {4}|\t)/.test(source.slice(line, from))) {
            out.push({ ...token('fence', line, to), mark: '', lang: '' });
          }
          return false;
        }
        case 'Comment':
        case 'CommentBlock': {
          const end = source.indexOf('-->', from + 4);
          if (end >= 0 && end + 3 <= to)
            out.push({ ...token('comment', from, end + 3, from + 4, end), mark: '<!--' });
          return false;
        }
        case 'HTMLBlock':
        case 'HTMLTag':
          out.push(token('html', from, to));
          return false;
      }
    },
  });
  return { tree, skip, tokens: out.sort((a, b) => a.from - b.from || b.to - a.to) };
}
