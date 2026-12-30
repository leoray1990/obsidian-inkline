import { looks, type Token, type Span, type Edit, type Kind } from './model';
import { parse } from './parser';

/** Only return source edits. Committing the transaction and confirmations belong to the view. */
function fail(reason: string): never {
  throw new Error(reason);
}
function ensure(source: string, range: Span) {
  if (
    !Number.isInteger(range.from) ||
    !Number.isInteger(range.to) ||
    range.from < 0 ||
    range.to < range.from ||
    range.to > source.length
  )
    fail('正文位置已改变，请重新选择。');
}
function replace(r: Span, insert: string): Edit {
  return { from: r.from, to: r.to, insert };
}
function body(t: Token): Span {
  return { from: t.start, to: t.end };
}
function contains(a: Span, b: Span) {
  return a.from <= b.from && b.to <= a.to;
}
function overlap(a: Span, b: Span) {
  return a.from < b.to && b.from < a.to;
}
function smaller(a: Span, b: Span) {
  return a.to - a.from - (b.to - b.from);
}
function text(s: string, r: Span) {
  return s.slice(r.from, r.to);
}
function oneLine(value: string) {
  if (/[\r\n]/.test(value)) fail('请使用单行文字。');
  return value;
}
function needed(value: string) {
  if (!value.trim()) fail('内容不能为空。');
  return value;
}
function tidy(source: string, edits: Edit[]): Edit[] {
  edits.sort((a, b) => a.from - b.from || a.to - b.to);
  const result: Edit[] = [];
  for (const e of edits) {
    ensure(source, e);
    if (text(source, e) === e.insert) continue;
    const prev = result[result.length - 1];
    if (prev && prev.to > e.from) fail('选区涉及重叠的样式，请分别修改。');
    if (prev && prev.to === e.from) {
      prev.to = e.to;
      prev.insert += e.insert;
    } else result.push(e);
  }
  return result;
}
/** Keep punctuation literal on conversion out of code/math, including line-start blocks. */
function literal(raw: string) {
  return raw
    .replace(/[\\`*_[\]<>~$#^|]|=(?==)|%(?=%)/g, (c) => '\\' + c)
    .replace(
      /^([ \t]*)([-+]|(?:\d+)([.)]))(?=\s|$)/gm,
      (_, indent, prefix, end) => indent + (end ? prefix.slice(0, -1) + '\\' + end : '\\' + prefix),
    )
    .replace(/^([ \t]*)(-{3,})(?=[ \t]*$)/gm, '$1\\$2');
}
function longest(s: string, re: RegExp) {
  return (s.match(re) || []).reduce((m, n) => Math.max(m, n.length), 0);
}
function inlineCode(s: string, min = 1) {
  const mark = '`'.repeat(Math.max(min, longest(s, /`+/g) + 1));
  const pad = /^`|`$|^ .* $/.test(s) && s.trim() ? ' ' : '';
  return mark + pad + s + pad + mark;
}
const colors = ['', '🔴', '🟠', '🟡', '🟢', '🔵', '🟣'];
const delimiters: Partial<Record<Kind, [string, string]>> = {
  bold: ['**', '**'],
  italic: ['*', '*'],
  strike: ['~~', '~~'],
  underline: ['<u>', '</u>'],
  highlight: ['==', '=='],
};

/**
 * A block token starts at its own marker. Every subsequent line contains the
 * complete ancestor prefix. Remove exactly that many quote levels, so a > in
 * the code itself or a child quote in a callout stays in the editable text.
 */
function blockLines(s: string, t: Token) {
  const fence = t.kind === 'fence';
  const raw = text(s, t).split('\n'),
    head = raw.shift()!,
    footer = fence ? raw.pop() : undefined;
  const before = s.slice(t.from === 0 ? 0 : s.lastIndexOf('\n', t.from - 1) + 1, t.from);
  // A list marker on the first line becomes indentation on continuation lines.
  const outer = before.replace(/(?:[-*+]|\d+[.)])(?=[ \t])/g, (m) => ' '.repeat(m.length));
  if (/[^ \t>]/.test(outer)) fail('无法安全地还原这个嵌套区块的缩进。');
  const own = fence ? '' : (head.match(/^>[ \t]?/)?.[0] ?? '> ');
  const prefix = fence && !outer.includes('>') ? '' : outer + own,
    depth = prefix.match(/>/g)?.length ?? 0;
  const indent = fence && depth ? prefix.slice(prefix.lastIndexOf('>') + 2) : '';
  function split(line: string) {
    let pos = 0,
      parent = 0,
      complete = true;
    for (let level = 0; level < depth; level++) {
      const m = /^[ \t]*>[ \t]?/.exec(line.slice(pos));
      if (!m) {
        complete = false;
        break;
      }
      parent = pos + m[0].indexOf('>');
      pos += m[0].length;
    }
    if (!complete && fence) fail('代码块内的引用层级不完整，无法安全编辑。');
    for (let i = 0; i < indent.length && line[pos] === ' '; i++) pos++;
    return {
      raw: line,
      prefix: line.slice(0, pos),
      outer: line.slice(0, complete ? parent : pos),
      content: line.slice(pos),
      complete,
    };
  }
  const rows = raw.map(split);
  function restore(line: string, index: number) {
    const row = rows[index];
    if (row?.complete && row.content === line) return row.raw;
    let mark = row?.complete && !indent && row.content ? row.prefix : prefix;
    if (mark.endsWith('>') && /^[ \t]/.test(line)) mark += ' ';
    return mark + line;
  }
  return {
    head,
    footer: footer === undefined ? undefined : split(footer),
    outer,
    own,
    depth,
    rows,
    restore,
    value: rows.map((r) => r.content).join('\n'),
  };
}
export function calloutText(s: string, t: Token) {
  if (t.kind !== 'callout') fail('请选择提示框。');
  return blockLines(s, t).value;
}
export function bodyText(s: string, t: Token) {
  const value = s.slice(t.start, t.end);
  if (t.kind === 'fence' && t.mark === '') return value.replace(/^(?: {4}|\t)/gm, '');
  if (t.kind === 'fence') return blockLines(s, t).value;
  if (t.kind === 'quote') {
    const { head, own, rows } = blockLines(s, t);
    return [head.slice(own.length), ...rows.map((r) => r.content)].join('\n');
  }
  if (t.kind === 'footDef') return value.replace(/\n(?: {2}|\t)/g, '\n');
  return value;
}

function strip(t: Token): Edit[] {
  return [
    { from: t.from, to: t.start, insert: '' },
    { from: t.end, to: t.to, insert: '' },
  ];
}
/**
 * Cut a style at selection boundaries. Leave its untouched sides wrapped, moving a
 * boundary past whitespace where a Markdown delimiter would otherwise stop working.
 */
function removeStyle(s: string, t: Token, range: Span, selectedColor?: string): Edit[] {
  const a = Math.max(t.start, range.from),
    b = Math.min(t.end, range.to);
  if (a >= b) return [];
  const before = s.slice(t.start, a),
    after = s.slice(b, t.end);
  const left = before.trimEnd(),
    right = after.trimStart();
  const middle = s.slice(a, b);
  if (t.kind === 'code') {
    const keep = (part: string) => (part ? inlineCode(part) : '');
    return [replace(t, keep(before) + literal(middle) + keep(after))];
  }
  if (selectedColor !== undefined) {
    if (t.kind !== 'highlight') fail('请先选择高亮文字。');
    if (t.color === selectedColor) return [];
    if (left || right) fail('相邻的高亮可能合并，请选择整段高亮再换色。');
    return [{ from: t.from, to: t.start, insert: '==' + selectedColor }];
  }
  const open = s.slice(t.from, t.start),
    close = s.slice(t.end, t.to);
  // Underscores are not delimiters in the middle of a word. Change only a split
  // run to equivalent star markers; an intact run keeps its authored spelling.
  if ((left || right) && /^_{1,2}$/.test(open)) {
    const stars = '*'.repeat(open.length);
    return [
      replace(
        t,
        (left ? stars + left + stars : '') +
          s.slice(t.start + left.length, t.end - right.length) +
          (right ? stars + right + stars : ''),
      ),
    ];
  }
  const p = t.start + left.length,
    q = t.end - right.length;
  return [
    left ? { from: p, to: p, insert: close } : { from: t.from, to: t.start, insert: '' },
    right ? { from: q, to: q, insert: open } : { from: t.end, to: t.to, insert: '' },
  ];
}
const inaccessible: Kind[] = [
  'math',
  'mathBlock',
  'image',
  'embed',
  'fence',
  'comment',
  'foot',
  'footInline',
  'html',
  'frontmatter',
  'tag',
  'blockId',
  'rule',
];
function ranged(s: string, sel: Span) {
  const frag = text(s, sel);
  needed(oneLine(frag));
  return {
    from: sel.from + frag.length - frag.trimStart().length,
    to: sel.to - frag.length + frag.trimEnd().length,
  };
}
/** Expand an exactly selected object's body through its delimiters without splitting a destination. */
function expand(s: string, tokens: Token[], sel: Span, addingCode: boolean) {
  let area = ranged(s, sel);
  for (const t of tokens.slice().sort(smaller)) {
    if (!overlap(t, area)) continue;
    if (inaccessible.includes(t.kind)) fail('请单独选择文字，避开嵌入、代码块或其他特殊内容。');
    const inside = contains(body(t), area);
    if (looks.includes(t.kind) || ['url', 'link', 'wiki'].includes(t.kind)) {
      if (inside && !contains(area, body(t))) {
        if (['wiki', 'url', 'code'].includes(t.kind)) fail('请选择完整的链接或行内代码。');
        continue;
      }
      if (addingCode) {
        if (inside && t.kind !== 'wiki' && t.kind !== 'url' && t.kind !== 'code') continue;
        fail('请先选择不含其他格式的文字，再设为行内代码。');
      }
      if (!contains(area, body(t))) fail('选区跨越了样式边界，请缩小范围。');
      area = { from: Math.min(t.from, area.from), to: Math.max(t.to, area.to) };
    } else if (t.kind === 'escape') {
      area = { from: Math.min(t.from, area.from), to: Math.max(t.to, area.to) };
    } else if (t.hide.some((h) => overlap(h, area))) fail('请只选中正文部分。');
  }
  return area;
}

/** A collapsed caret edits the innermost continuous style; a selection affects only its intersection. */
function styleEdits(
  source: string,
  tokens: Token[],
  range: Span,
  action: Kind | 'clear',
  color?: string,
): Edit[] {
  ensure(source, range);
  if (action !== 'clear' && !looks.includes(action)) fail('此格式需要单独编辑。');
  if (color !== undefined && (action !== 'highlight' || !colors.includes(color)))
    fail('请选择可用的高亮颜色。');
  const caret = range.from === range.to;
  const context = tokens.filter((t) => (caret ? contains(body(t), range) : overlap(t, range))).sort(smaller);
  const styles = context.filter((t) => looks.includes(t.kind));
  if (action === 'clear' && caret) {
    return tidy(
      source,
      styles.flatMap((t) => (t.kind === 'code' ? [replace(t, literal(bodyText(source, t)))] : strip(t))),
    );
  }
  let area: Span = range;
  if (caret) {
    const anchor =
      styles.find((t) => t.kind === action) ||
      context.find((t) => looks.includes(t.kind) || ['link', 'url', 'wiki'].includes(t.kind));
    if (!anchor) fail('请先选中要设置样式的文字。');
    area = body(anchor);
  }
  const matches = styles.filter((t) => overlap(body(t), area) && (action === 'clear' || t.kind === action));
  if (matches.length) {
    if (action !== 'clear' && !matches.some((t) => contains(t, area)))
      fail('这段文字包含多种样式，请分别设置。');
    const edits: Edit[] = [];
    for (const t of matches) {
      if (contains(area, body(t))) {
        edits.push(...removeStyle(source, t, area, color));
        continue;
      }
      let selection = area;
      for (const inner of context) {
        if (inner === t || !contains(body(t), inner) || !overlap(body(inner), selection)) continue;
        if (contains(selection, body(inner))) {
          // A visible selection omits hidden edges. Include the whole inner object
          // before splitting the outer run, e.g. removing italic from ***word***.
          selection = { from: Math.min(selection.from, inner.from), to: Math.max(selection.to, inner.to) };
          continue;
        }
        // Closing a parent inside a link, code literal or nested style would break the child.
        if (
          (selection.from > inner.start && selection.from < inner.end) ||
          (selection.to > inner.start && selection.to < inner.end)
        ) {
          if (action === 'clear' && looks.includes(inner.kind)) continue;
          fail('这里有嵌套内容，请选择完整的内层文字。');
        }
      }
      const fragment = removeStyle(source, t, selection, color);
      // When splitting multiple layers, close inside-out and reopen outside-in.
      if (fragment.length === 2 && fragment[1].from === fragment[1].to) edits.unshift(fragment.pop()!);
      edits.push(...fragment);
    }
    return tidy(source, edits);
  }
  if (action === 'clear') return [];
  const r = expand(
    source,
    tokens.filter((t) => overlap(t, area)),
    area,
    action === 'code',
  );
  if (action === 'code') return [replace(r, inlineCode(text(source, r)))];
  const pair = delimiters[action];
  if (!pair) fail('暂不支持这项操作。');
  return [
    { from: r.from, to: r.from, insert: pair[0] + (color || '') },
    { from: r.to, to: r.to, insert: pair[1] },
  ];
}

/** Verify that the proposed style change leaves all displayed characters intact.
 * Markdown's punctuation rules can otherwise merge adjacent or nested delimiters. */
function visible(source: string, tokens: Token[]) {
  const hidden = tokens.flatMap((t) => t.hide).sort((a, b) => a.from - b.from);
  let p = 0,
    plain = '';
  for (const r of hidden) {
    if (r.from > p) plain += source.slice(p, r.from);
    p = Math.max(p, r.to);
  }
  return plain + source.slice(p);
}
export function format(
  source: string,
  tokens: Token[],
  range: Span,
  action: Kind | 'clear',
  color?: string,
): Edit[] {
  const edits = styleEdits(source, tokens, range, action, color);
  if (!edits.length) return [];
  let changed = '',
    pos = 0;
  for (const e of edits) {
    changed += source.slice(pos, e.from) + e.insert;
    pos = e.to;
  }
  changed += source.slice(pos);
  if (visible(source, tokens) !== visible(changed, parse(changed)))
    fail('这个范围会改变原文显示，请选择完整的样式或文字。');
  return edits;
}
type Values = Record<string, string>;
function destination(value: string, wiki: boolean) {
  let v = needed(oneLine(value)).trim();
  if (/[\x00-\x1F\x7F]/.test(v) || /^(?:javascript|data|vbscript):/i.test(v.replace(/\s/g, '')))
    fail('请使用有效的笔记名、文件路径或链接。');
  if (wiki) {
    if (/[[\]|]/.test(v)) fail('请勿在笔记名中使用方括号或竖线。');
    return v;
  }
  if (/[<>]/.test(v)) fail('请输入不带尖括号的链接地址。');
  return /[\s()]/.test(v) ? '<' + v + '>' : v;
}
function wikiLabel(label: string) {
  if (/[[\]|]/.test(oneLine(label))) fail('双链显示文字不能包含方括号或竖线。');
  return label;
}
function mdLabel(label: string) {
  return oneLine(label).replace(/\\.|[[\]]/g, (v) => (v.length === 1 ? '\\' + v : v));
}
/** Build an explicit alias instead of renaming a note on in-place edits. */
export function addLink(
  source: string,
  range: Span,
  values: { text: string; target: string; wiki?: string },
): Edit[] {
  ensure(source, range);
  if (/\n/.test(text(source, range))) fail('链接不能跨段落。');
  const wiki = values.wiki === '1',
    target = destination(values.target, wiki);
  const label = values.text || text(source, range);
  let sep = '|';
  // A selection can start outside a link and end inside its hidden destination.
  // Replacing that range would orphan punctuation or silently discard the target.
  for (const t of parse(source)) {
    if (!overlap(t, range)) continue;
    if (t.kind === 'table') {
      if (/(^|[^\\])\|/.test(label + target) || /(^|[^\\])\|/.test(text(source, range)))
        fail('链接不能跨单元格，也不能含未转义的竖线。');
      sep = '\\|';
    }
    if (inaccessible.includes(t.kind) || ['link', 'wiki', 'url', 'code'].includes(t.kind))
      fail('请单独选择文字，避开已有链接或特殊内容。');
    if (t.hide.some((h) => overlap(range, h)) && !(contains(range, t) && !wiki && looks.includes(t.kind)))
      fail('选区跨越了样式边界，请只选中显示文字。');
  }
  const insert = wiki
    ? '[[' + target + (label && label !== target ? sep + wikiLabel(label) : '') + ']]'
    : '[' + mdLabel(label || values.target) + '](' + target + ')';
  const changed = source.slice(0, range.from) + insert + source.slice(range.to);
  if (
    !parse(changed).some(
      (t) =>
        t.kind === (wiki ? 'wiki' : 'link') && t.from === range.from && t.to === range.from + insert.length,
    )
  )
    fail('这里无法安全地插入链接，请检查所选文字或网址。');
  return [replace(range, insert)];
}
function editLink(s: string, t: Token, v: Values, linkOnly: boolean, inTable: boolean) {
  const wiki = t.kind === 'embed' || t.kind === 'wiki',
    image = t.kind === 'embed' || t.kind === 'image';
  const raw = text(s, t),
    target = t.target ?? bodyText(s, t);
  const title = v.target?.trim() ?? target;
  const old = bodyText(s, t);
  if (t.kind === 'url') {
    const next = v.target?.trim() ?? v.text?.trim() ?? target;
    if (next === target) return [];
    if (!/^(?:(?:[a-z][a-z\d+.-]*:\/\/|mailto:|www\.)[^\s<>]+|[\w.+-]+@[\w.-]+\.[a-z]{2,})$/i.test(next))
      fail('请填写完整的网址或邮件地址。');
    destination(next, false);
    return [replace(body(t), next)];
  }
  const label = v.text ?? old;
  const size = linkOnly ? '' : (v.size ?? t.size ?? '').trim();
  if (size && !/^[1-9]\d*(?:x[1-9]\d*)?$/.test(size)) fail('尺寸请填正整数或宽x高，例如 320 或 320x180。');
  if (!linkOnly && title === target && label === old && size === (t.size ?? '')) return [];
  const start = image && !linkOnly ? '!' : '';
  const sep = inTable ? '\\|' : '|';
  if (wiki) {
    const dest = destination(title, true);
    const hasAlias = t.start > t.from + (image ? 3 : 2);
    // Width belongs to the embed, never to the link alias. A plain embed's file name follows a new target.
    const alias = label && (hasAlias || (label !== old && label !== title)) ? sep + wikiLabel(label) : '';
    if (alias && size) fail('双链嵌入不支持同时设置别名和尺寸。');
    return [replace(t, start + '[[' + dest + alias + (size ? sep + size : '') + ']]')];
  }
  // Retain a source title and the author's original URL escaping when editing the label alone.
  const suffix = raw.slice(t.end - t.from);
  const close = suffix.indexOf('](');
  if (close < 0 || !raw.endsWith(')')) fail('此链接含引用定义，请在原定义中修改。');
  let tail = suffix.slice(close);
  if (title !== target) {
    const dest = destination(title, false);
    const rest = tail.slice(2).trimStart();
    const previous = rest.startsWith('<') ? '<' + target + '>' : target;
    if (!rest.startsWith(previous)) fail('链接地址无法安全定位，请检查原文。');
    tail = '](' + dest + rest.slice(previous.length);
  }
  const printed = label || (linkOnly || !image ? title : '');
  const display = printed === old ? old : mdLabel(printed);
  if (inTable && (/(^|[^\\])\|/.test(display) || /(^|[^\\])\|/.test(title))) fail('表格内的竖线需要转义。');
  return [replace(t, start + '[' + display + (size ? sep + size : '') + tail)];
}

/** Keep raw fields and the first field's document offset per line. An escaped
 * pipe, including a wikilink alias separator, belongs to the field. */
export function readTable(source: string, t: Token) {
  if (t.kind !== 'table') fail('请选择表格。');
  // A table token in a quote starts after the first '>', but later lines
  // still contain quote markers. Exclude only the enclosing quote levels.
  const prefix = source.slice(source.lastIndexOf('\n', t.from - 1) + 1, t.from);
  const depth = /^[ \t>]+$/.test(prefix) ? prefix.split('>').length - 1 : 0;
  const container = depth ? new RegExp('^(?:[ \\t]*>){' + depth + '}[ \\t]?') : undefined;
  const offsets: number[] = [];
  let offset = t.from;
  const lines = text(source, t).split('\n');
  const rows = lines.map((raw, index) => {
    const line = container && index ? raw.replace(container, '') : raw;
    offsets.push(offset + raw.length - line.length + (line.match(/^\s*\|/)?.[0].length ?? 0));
    offset += raw.length + 1;
    if (container) lines[index] = line;
    const cells: string[] = [];
    let start = 0;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '\\') {
        i++;
        continue;
      }
      if (line[i] !== '|') continue;
      if (start !== 0 || line.slice(0, i).trim()) cells.push(line.slice(start, i));
      start = i + 1;
    }
    if (line.slice(start).trim()) cells.push(line.slice(start));
    return cells;
  });
  if (
    !rows[0].length ||
    rows.length < 2 ||
    rows[1].length !== rows[0].length ||
    !rows[1].every((s) => /^:?-+:?$/.test(s.trim()))
  )
    fail('请先检查表格的列数与分隔行。');
  const width = rows[0].length;
  return {
    rows, offsets, width, height: rows.length - 1,
    standalone: container ? lines : undefined,
    regular: !container && rows.every(row => row.length === width),
  };
}
function tableRows(source: string, t: Token) {
  const grid = readTable(source, t);
  // Short rows render with empty cells, but structural edits still require a complete grid.
  if (!grid.regular) fail('请先检查表格的列数与分隔行。');
  return grid.rows;
}
export function tableData(source: string, t: Token) {
  return tableRows(source, t)
    .filter((_, i) => i !== 1)
    .map((row) => row.map((cell) => cell.trim().replace(/\\\|/g, '|')));
}
/** A single change set for the native, possibly non-contiguous cell selection.
 * Work against the original cell offsets so an escaped pipe or a repeated
 * value can never steer the edit to a neighbouring cell. */
export function batchTable(
  s: string,
  t: Token,
  cells: import('./model').Cell[],
  op: 'left' | 'right' | 'center' | 'clear',
) {
  ensure(s, t);
  const rows = tableRows(s, t);
  const raw = text(s, t).split('\n');
  const selected = new Map<number, Set<number>>();
  for (const { row, col } of cells) {
    if (
      !Number.isInteger(row) ||
      row < 0 ||
      !Number.isInteger(col) ||
      col < 0 ||
      rows[row ? row + 1 : 0]?.[col] === undefined
    )
      fail('表格选区已改变，请重新选择。');
    const n = op === 'clear' ? (row ? row + 1 : 0) : 1;
    if (!selected.has(n)) selected.set(n, new Set());
    selected.get(n)!.add(col);
  }
  const changes: Edit[] = [];
  let offset = t.from;
  rows.forEach((line, r) => {
    if (selected.has(r)) {
      let start = offset + (raw[r].match(/^\s*\|/)?.[0].length ?? 0);
      line.forEach((value, c) => {
        if (selected.get(r)!.has(c) && value.trim()) {
          const from = start + value.length - value.trimStart().length;
          const to = start + value.trimEnd().length;
          const insert = { left: ':---', center: ':---:', right: '---:', clear: '' }[op];
          changes.push({ from, to, insert });
        }
        start += value.length + 1;
      });
    }
    offset += raw[r].length + 1;
  });
  return tidy(s, changes);
}
function table(s: string, t: Token, v: Values) {
  const rows = tableRows(s, t),
    count = rows[0].length,
    row = Number(v.row ?? 0),
    col = Number(v.col ?? 0);
  if (
    !Number.isInteger(row) ||
    row < 0 ||
    row >= rows.length - 1 ||
    !Number.isInteger(col) ||
    col < 0 ||
    col >= count
  )
    fail('单元格位置已改变，请重选。');
  const raw = text(s, t).split('\n');
  const i = row ? row + 1 : 0;
  const switchCells = (a: unknown[], at: number, offset: number, min: number) => {
    const next = at + offset;
    if (at < min || next < min || next >= a.length) fail('不能移动到表格边界以外或交换表头。');
    [a[at], a[next]] = [a[next], a[at]];
  };
  const aligned = { left: ':---', center: ':---:', right: '---:' };
  if (v.op === 'cell' || v.op === 'left' || v.op === 'center' || v.op === 'right') {
    const n = v.op === 'cell' ? i : 1;
    const value =
      v.op === 'cell'
        ? oneLine(v.text ?? '').replace(/\\.|[|]/g, (p) => (p === '|' ? '\\|' : p))
        : aligned[v.op];
    const old = rows[n][col];
    const leading = old.match(/^\s*/)?.[0] ?? '';
    const adjusted = leading + value + (old.trim() ? old.slice(old.trimEnd().length) : '');
    const left = raw[n].match(/^\s*\|/)?.[0] ?? '';
    const start =
      raw.slice(0, n).reduce((acc, r) => acc + r.length + 1, t.from) +
      left.length +
      rows[n].slice(0, col).reduce((a, c) => a + c.length + 1, 0);
    return [replace({ from: start, to: start + old.length }, adjusted)];
  }
  switch (v.op) {
    case 'insertRow':
      rows.splice(i === 0 ? 2 : i + 1, 0, Array<string>(count).fill('  '));
      break;
    case 'deleteRow':
      if (!i) fail('不能单独删除表头。');
      rows.splice(i, 1);
      break;
    case 'insertCol':
      rows.forEach((r, n) => r.splice(col + 1, 0, n === 1 ? ' --- ' : '  '));
      break;
    case 'deleteCol':
      if (count === 1) fail('请至少保留一列。');
      rows.forEach((r) => r.splice(col, 1));
      break;
    case 'up':
    case 'down':
      switchCells(rows, i, v.op === 'up' ? -1 : 1, 2);
      break;
    case 'moveLeft':
    case 'moveRight':
      rows.forEach((r) => switchCells(r, col, v.op === 'moveLeft' ? -1 : 1, 0));
      break;
    default:
      fail('请选择表格操作。');
  }
  return [replace(t, rows.map((r) => '|' + r.join('|') + '|').join('\n'))];
}

/** Keep opening/closing marker style and attributes unless a literal line would close the edited block. */
function fence(s: string, t: Token, v: Values) {
  const prev = bodyText(s, t),
    next = (v.text ?? prev).replace(/\r\n?/g, '\n'),
    lang = (v.lang ?? t.lang ?? '').trim();
  if (lang === (t.lang ?? '') && next === prev) return [];
  if (lang && lang !== t.lang && !/^[\p{L}\p{N}_#+.-]+$/u.test(lang)) fail('语言名称中不能包含空格或围栏。');
  if (t.mark === '') {
    if (!lang)
      return [
        replace(
          t,
          next
            .split('\n')
            .map((line) => '    ' + line)
            .join('\n'),
        ),
      ];
    const mark = '`'.repeat(Math.max(3, longest(next, /`+/g) + 1));
    return [replace(t, mark + lang + '\n' + next + '\n' + mark)];
  }
  const { head: header, footer, rows, restore, depth } = blockLines(s, t);
  const mark = header.match(/^(?:`{3,}|~{3,})/)?.[0];
  if (!mark || !footer || !/^[ \t]*(?:`{3,}|~{3,})[ \t]*$/.test(footer.content))
    fail('代码围栏不完整，请先检查原文。');
  let info = header.slice(mark.length);
  if (lang !== (t.lang ?? '')) info = t.lang ? info.replace(t.lang, lang) : lang + info;
  const length = Math.max(
    mark.length,
    longest(next, mark.startsWith('`') ? /^ {0,3}`+(?=[ \t]*$)/gm : /^ {0,3}~+(?=[ \t]*$)/gm) + 1,
  );
  const open = mark[0].repeat(length),
    close = length === mark.length ? footer.raw : footer.raw.replace(/`+|~+/, open);
  const contents = next || rows.length ? next.split('\n').map(restore) : [];
  const result = [open + info, ...contents, close].join('\n');
  if (depth) {
    // Confirm the new body still belongs to this fence and to the same quote.
    const changed = s.slice(0, t.from) + result + s.slice(t.to);
    const check = parse(changed).find(
      (n) => n.kind === 'fence' && n.from === t.from && n.to === t.from + result.length,
    );
    if (!check || bodyText(changed, check) !== next) fail('无法保留代码块及外层引用，请检查缩进与围栏。');
  }
  return [replace(t, result)];
}
function math(s: string, t: Token, v: Values) {
  const expression = needed(v.text ?? bodyText(s, t));
  const block = v.mode !== undefined ? v.mode === 'block' : t.kind === 'mathBlock';
  if (/(^|[^\\])\$\$/.test(expression)) fail('请只填写公式内容，不需要两侧的公式标记。');
  if (!block && (/\n/.test(expression.trim()) || /(^|[^\\])\$/.test(expression)))
    fail('多行公式或含美元符号的公式请使用独立显示。');
  const clean = expression.trim();
  if (block === (t.kind === 'mathBlock') && expression === bodyText(s, t)) return [];
  if (block) return [replace(t, '$$' + (clean.includes('\n') ? '\n' + clean + '\n' : clean) + '$$')];
  return [replace(t, '$' + clean + '$')];
}
function heading(s: string, t: Token, v: Values) {
  const level = Number(v.level ?? t.level ?? 1);
  if (!Number.isInteger(level) || level < 1 || level > 6) fail('标题请选择 1 至 6 级。');
  const next = needed(oneLine(v.text ?? bodyText(s, t)));
  if (t.level === level) return [replace(body(t), next)];
  const trailer = s.slice(t.end, t.to);
  return [replace(t, '#'.repeat(level) + ' ' + next + (/\n/.test(trailer) ? '' : trailer))];
}
function quote(s: string, t: Token, action: string, v: Values) {
  const raw = text(s, t);
  const lines = blockLines(s, t);
  const head = /^([ \t]*>[ \t]*)\[!([^\]\r\n]+)\]([-+]?)([ \t]*)([^\n]*)/i.exec(lines.head);
  if (t.kind === 'callout' && !head) fail('提示框类型无法识别，请检查原文。');
  const title = head?.[5] ?? '';
  if (action === 'plain' || action === 'quote') {
    const keep = action === 'quote';
    if (keep && !head) return [];
    const first = head ? title : lines.head.slice(lines.own.length);
    const rows = lines.rows.slice();
    const result: string[] = [];
    // Without a title, move the first body line up. Prefixes outside the token
    // still exist on that line, e.g. the parent in "> > [!tip]".
    if (!head || first) result.push((keep ? lines.own : '') + first);
    else if (rows.length) result.push((keep ? lines.own : '') + rows.shift()!.content);
    for (const row of rows) result.push(keep ? row.raw : row.outer + row.content);
    return [replace(t, result.join('\n'))];
  }
  if (action !== 'edit' && action !== 'callout') fail('此引用操作不可用。');
  const mark = (v.mark ?? t.mark?.split('|')[0] ?? 'info').trim(),
    fold = v.fold ?? head?.[3] ?? '';
  if (!/^[\p{L}\p{N}_-]+$/u.test(mark) || !['+', '-', ''].includes(fold))
    fail('请检查提示框类型和折叠设置。');
  const name = oneLine(v.title ?? title);
  const metadata = head?.[2].match(/\|.*$/)?.[0] ?? '';
  const same = head && mark === t.mark && fold === head[3] && name === title;
  const prefix = same
    ? lines.head
    : (head?.[1] ?? '> ') + '[!' + mark + metadata + ']' + fold + (name ? (head?.[4] || ' ') + name : '');
  const next = v.text?.replace(/\r\n?/g, '\n');
  if (next === undefined || (head && next === lines.value)) {
    const tail = head ? raw.slice(head[0].length) : '\n' + lines.outer + raw;
    return [replace(t, prefix + tail)];
  }
  const result = [prefix, ...(next ? next.split('\n').map(lines.restore) : [])].join('\n');
  const changed = s.slice(0, t.from) + result + s.slice(t.to);
  const check = parse(changed).find(
    (n) => n.kind === 'callout' && n.from === t.from && n.to === t.from + result.length,
  );
  if (!check || calloutText(changed, check) !== next) fail('无法保留提示框的引用层级，请检查正文和缩进。');
  return [replace(t, result)];
}
/** Descendant lines move with their parent, stopping before a sibling or unrelated paragraph. */
function indentList(s: string, t: Token, out: boolean) {
  const start = s.lastIndexOf('\n', t.from - 1) + 1;
  const indentation = s.slice(start, t.from);
  if (!/^[\t ]*$/.test(indentation)) fail('暂不支持在嵌套区块中调整缩进。');
  if (out && !indentation) fail('已在最外层。');
  const offset = out ? (indentation.endsWith('\t') ? '\t' : indentation.endsWith('  ') ? '  ' : ' ') : '  ';
  const edits: Edit[] = [];
  for (let i = start; i < s.length; ) {
    const end = s.indexOf('\n', i),
      line = s.slice(i, end < 0 ? s.length : end);
    if (line.trim()) {
      const spaces = line.match(/^[ \t]*/)?.[0] ?? '';
      if (i !== start && spaces.length <= indentation.length) break;
      if (!spaces.startsWith(indentation)) fail('缩进方式不一致，请先统一空格或制表符。');
      const pos = i + indentation.length;
      edits.push({ from: pos - (out ? offset.length : 0), to: pos, insert: out ? '' : offset });
    }
    if (end < 0) break;
    i = end + 1;
  }
  return edits;
}
function list(s: string, t: Token, action: string, v: Values) {
  if (action === 'indent' || action === 'outdent') return indentList(s, t, action === 'outdent');
  const original = s.slice(t.from, t.start);
  const prefix = /^([*+-]|\d+[.)])([ \t]+)/.exec(original);
  if (!prefix) fail('未能定位列表标记。');
  const marker = prefix[1],
    gap = prefix[2];
  if (action === 'toggle' && t.kind === 'task') {
    const i = original.indexOf('[') + 1;
    if (i === 0 || original[i + 1] !== ']') fail('无法识别这个任务状态。');
    return [{ from: t.from + i, to: t.from + i + 1, insert: /[xX]/.test(original[i]) ? ' ' : 'x' }];
  }
  if (action === 'edit' && t.kind === 'task' && v.mark !== undefined) {
    if (!/^[^\r\n\[\]]$/.test(v.mark)) fail('任务状态需要单个字符。');
    const i = original.indexOf('[') + 1;
    if (i === 0 || original[i + 1] !== ']') fail('任务标记不完整。');
    return [{ from: t.from + i, to: t.from + i + 1, insert: v.mark }];
  }
  if (action === 'edit') return [replace(body(t), needed(oneLine(v.text ?? bodyText(s, t))))];
  const out =
    action === 'bullet'
      ? (/^\d/.test(marker) ? '-' : marker) + gap
      : action === 'number'
        ? (/^\d/.test(marker) ? marker : '1.') + gap
        : action === 'task'
          ? marker + gap + '[' + (t.kind === 'task' ? t.mark : ' ') + '] '
          : action === 'plain'
            ? ''
            : fail('请选择列表样式。');
  return [{ from: t.from, to: t.start, insert: out }];
}

function plain(s: string, t: Token) {
  const label = bodyText(s, t);
  switch (t.kind) {
    case 'fence': {
      if (t.mark === '') return [replace(t, literal(label))];
      const { depth, outer, restore } = blockLines(s, t);
      if (!depth) return [replace(t, literal(label))];
      // The opener's outer prefix is outside the edit and already covers line one.
      const lines = literal(label).split('\n');
      if (outer.endsWith('>') && /^[ \t]/.test(lines[0])) lines[0] = ' ' + lines[0];
      return [replace(t, lines.map((line, i) => (i ? restore(line, i) : line)).join('\n'))];
    }
    case 'code':
    case 'math':
    case 'mathBlock':
      return [replace(t, literal(label))];
    case 'link':
    case 'wiki':
      return [replace(t, label || t.target || '')];
    case 'heading':
    case 'tag':
    case 'comment':
    case 'footInline':
      return [replace(t, label)];
    case 'bold':
    case 'italic':
    case 'strike':
    case 'highlight':
    case 'underline':
      return strip(t);
    case 'url':
      fail('裸网址没有独立的显示名，请编辑网址。');
    default:
      return fail('无法将此内容安全地转换为正文。');
  }
}
function modify(s: string, tokens: Token[], t: Token, action: string, v: Values): Edit[] {
  if (action === 'remove') {
    if (
      !['image', 'embed', 'foot', 'footInline', 'comment', 'rule', 'blockId'].includes(t.kind) &&
      !(t.kind === 'fence' && ['query', 'base'].includes(t.lang || ''))
    )
      fail('请先将内容转为正文，避免误删。');
    return [replace(t, '')];
  }
  if (t.kind === 'list' || t.kind === 'task') return list(s, t, action, v);
  if (t.kind === 'quote' || t.kind === 'callout') return quote(s, t, action, v);
  if (action === 'plain') return plain(s, t);
  if (action === 'table' && t.kind === 'table') return table(s, t, v);
  if (action === 'toggle' && ['math', 'mathBlock'].includes(t.kind))
    return math(s, t, { mode: t.kind === 'math' ? 'block' : 'inline' });
  if (
    (action === 'toLink' && ['image', 'embed'].includes(t.kind)) ||
    (action === 'edit' && ['link', 'wiki', 'image', 'embed', 'url'].includes(t.kind))
  )
    return editLink(
      s,
      t,
      v,
      action === 'toLink',
      tokens.some((p) => p.kind === 'table' && contains(p, t)),
    );
  if (action !== 'edit') fail('这里不支持此操作。');
  const value = v.text ?? bodyText(s, t);
  switch (t.kind) {
    case 'heading':
      return heading(s, t, v);
    case 'math':
    case 'mathBlock':
      return math(s, t, v);
    case 'fence':
      return fence(s, t, v);
    case 'code':
      return value === bodyText(s, t)
        ? []
        : [replace(t, inlineCode(needed(oneLine(value)), t.mark?.length || 1))];
    case 'foot': {
      const defs = tokens.filter((o) => o.kind === 'footDef' && o.target === t.target);
      if (defs.length !== 1) fail('缺少唯一的脚注定义，请先检查脚注编号。');
      return modify(s, tokens, defs[0], 'edit', v);
    }
    case 'footDef':
      return [replace(body(t), needed(value).replace(/\n/g, '\n  '))];
    case 'footInline':
      return [replace(body(t), mdLabel(needed(value)))];
    case 'comment':
      if ((text(s, t).startsWith('%%') && value.includes('%%')) || value.includes('-->'))
        fail('注释内容不能含有结束标记。');
      return [replace(body(t), needed(value))];
    case 'tag': {
      const tag = oneLine(needed(value)).replace(/^#/, '');
      if (!/^[\p{L}\p{N}\p{M}_/-]+$/u.test(tag) || /^\d+$/.test(tag)) fail('请填写有效的标签名称。');
      return [replace(t, '#' + tag)];
    }
    default:
      return fail('此对象需要使用原有的专用编辑器。');
  }
}
export function update(
  source: string,
  tokens: Token[],
  token: Token,
  action: string,
  values: Values = {},
): Edit[] {
  ensure(source, token);
  return tidy(source, modify(source, tokens, token, action, values));
}
