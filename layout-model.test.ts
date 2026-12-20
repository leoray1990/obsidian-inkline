import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from './parser';
import type { Edit, Span } from './model';
import { altText, captionText, groups, labelEdit, layoutEdit, orderEdit } from './layout-model';

const a = '![灯塔|320x220](<images/东岬 (1).svg> "山上的灯塔")';
const b = '![[海边/浅滩.webp|220]]';
const c = '![渔港](https://example.org/c?size=large#part)';
const body = '走到 **东岬** 时，[[灯塔]] 亮了。🌅';
const cap = '*东岬步道 · 从落日到月升*';
const parseGroups = (s: string) => groups(s, parse(s));
const slice = (s: string, span: Span) => s.slice(span.from, span.to);

function one(s: string) {
  const found = parseGroups(s);
  assert.equal(found.length, 1, s);
  return found[0];
}
function apply(s: string, changes: Edit[]) {
  let next = '', pos = 0;
  for (const e of changes) {
    assert.ok(e.from >= pos && e.from <= e.to && e.to <= s.length);
    next += s.slice(pos, e.from) + e.insert;
    pos = e.to;
  }
  return next + s.slice(pos);
}

test('all four layouts use portable Markdown and preserve prose, captions and original images', () => {
  const layouts = {
    left: a + ' ' + body + '\n\n' + b + ' ' + c,
    right: body + ' ' + a + '\n\n' + b + ' ' + c,
    row: body + '\n\n' + [a, b, c].join(' '),
    stack: [body, a, b, c].join('\n\n'),
  };
  const note = (text: string) => '# 笔记\n\n' + text + '\n\n' + cap + '\n\n下一个段落。';
  for (const [layout, text] of Object.entries(layouts)) {
    const s = note(text), g = one(s);
    assert.equal(g.layout, layout);
    assert.deepEqual(g.images.map(img => slice(s, img)), [a, b, c]);
    assert.equal(slice(s, g), text + '\n\n' + cap);
    assert.equal(slice(s, g.body!), body);
    assert.equal(slice(s, g.caption!), cap.slice(1, -1));
    for (const target of ['left', 'right', 'row', 'stack'] as const)
      assert.equal(apply(s, layoutEdit(s, g, target)), note(layouts[target]));
    assert.deepEqual(orderEdit(s, g, [0, 1, 2]), []);
    const moved = apply(s, orderEdit(s, g, [1, 2, 0]));
    assert.deepEqual(one(moved).images.map(img => slice(moved, img)), [b, c, a]);
  }
});

test('plain lines and CRLF group correctly without eating unrelated paragraphs', () => {
  for (const nl of ['\n', '\r\n']) {
    for (const gap of [nl, nl + nl]) {
      const s = [a, b, c, cap].join(gap);
      const g = one(s);
      assert.equal(g.layout, 'stack');
      assert.equal(g.images.length, 3);
      assert.equal(captionText(s, g), cap.slice(1, -1));
      assert.equal(apply(s, layoutEdit(s, g, 'row')), [a, b, c].join(' ') + gap + cap);
    }
  }
  for (const s of [body + '\n' + a, a + '\n\n' + body]) {
    const g = one(s);
    assert.equal(slice(s, g.body!), body);
    assert.equal(apply(s, layoutEdit(s, g, 'left')), a + ' ' + body);
    assert.equal(apply(s, layoutEdit(s, g, 'right')), body + ' ' + a);
  }
  const multiple = '上一段\n其次\n\n' + a + '\n' + b + '\n\n下一段\n接下来';
  assert.equal(one(multiple).body, undefined);
  assert.equal(apply(multiple, layoutEdit(multiple, one(multiple), 'row')), multiple.replace(a + '\n', a + ' '));
  assert.equal(parseGroups([a, b, c].join('\n\n\n')).length, 3);
  const manual = [a + ' ' + body, b, c, cap].join('\n');
  assert.equal(one(manual).images.length, 3);
  assert.equal(apply(manual, layoutEdit(manual, one(manual), 'row')),
    body + '\n\n' + [a, b, c].join(' ') + '\n' + cap);
});

test('empty wrap prepares a real insertion point without placeholder markup', () => {
  for (const s of [a, [a, b].join(' '), [a, b, c].join(' ') + '\n\n' + cap]) {
    for (const side of ['left', 'right'] as const) {
      const t = apply(s, layoutEdit(s, one(s), side));
      const g = one(t);
      assert.equal(g.layout, side);
      assert.equal(g.images.length, one(s).images.length);
      const { from, to } = g.body!;
      assert.equal(from, to);
      const typed = t.slice(0, from) + body + t.slice(to);
      assert.equal(slice(typed, one(typed).body!), body);
      assert.equal(apply(t, layoutEdit(t, g, 'row')), s);
    }
  }
});

test('never treat code, containers, linked pictures, unrelated embeds or sentence fragments as layouts', () => {
  for (const s of [
    '~~~md\n' + a + '\n~~~', '    ' + a, '---\n' + a + '\n---',
    '> ' + a, '- ' + a, '1. ' + a, '- [x] ' + a, '- x\n' + a,
    '# ' + a, '==' + a + '==', '[' + a + '](https://example.org/)',
    '| a | b |\n| --- | --- |\n| ' + a + ' | ' + b + ' |',
    '![[备忘]]', '![[备忘#tower.png]]', '![[a.mp4]]', '![[doc.pdf#page=2]]', '![](memo.pdf)',
    '前面' + a + '后面', a + '文字' + b, a + ' ![[非图片]]',
    a + ' # 标题', a + ' - 列表', a + ' ~~~ts', '<!--\n' + a + '\n-->',
  ]) assert.deepEqual(parseGroups(s), [], s);
});

test('a whole italic paragraph is distinct from the following image caption', () => {
  for (const text of ['*整段斜体*', '　保留全角　', '**加粗**', '~~删除~~', '[链接](url)']) {
    let s = a + ' ' + text + '\n\n' + b + ' ' + c + '\n\n' + cap;
    const original = s;
    for (const target of ['stack', 'row', 'right', 'left'] as const) {
      s = apply(s, layoutEdit(s, one(s), target));
      assert.equal(slice(s, one(s).body!), text);
      assert.equal(captionText(s, one(s)), cap.slice(1, -1));
    }
    assert.equal(s, original);
  }
  const separate = parseGroups(a + '\n\n' + cap + '\n\n' + c);
  assert.equal(separate.length, 2);
  assert.equal(separate[1].body, undefined);
});

test('reorder preserves the original gaps, including repeated URLs, and rejects invalid permutations', () => {
  const s = a + '   ' + b + '\t' + a;
  const g = one(s);
  assert.equal(apply(s, orderEdit(s, g, [1, 0, 2])), b + '   ' + a + '\t' + a);
  for (const order of [[1, 1, 2], [1], [-1, 0, 1], [0, 1, 3], [0.5, 1, 2]])
    assert.throws(() => orderEdit(s, g, order));
  assert.throws(() => orderEdit('changed', g, [0, 1, 2]));
});

test('alt and caption edits are literal and local, and never discard dimensions or titles', () => {
  const alt = '海边 [日落] \\ 旧港', caption = '图注 *海* 和 ![[船]] & 霞光';
  const s = a + ' ' + body + '\n\n正文';
  const t = apply(s, labelEdit(s, one(s), 0, alt, caption));
  const g = one(t);
  assert.equal(altText(t, g.images[0]), alt);
  assert.equal(captionText(t, g), caption);
  assert.ok(t.includes('|320x220](<images/东岬 (1).svg> "山上的灯塔") ' + body));
  assert.deepEqual(labelEdit(t, g, 0, alt, caption), []);
  assert.equal(apply(t, labelEdit(t, g, 0, '灯塔', '')), s);
  assert.throws(() => labelEdit(s, one(s), 0, '新\n图', caption));
  const wiki = '![[图.png]]';
  assert.equal(altText(wiki, one(wiki).images[0]), '');
  const alias = apply(wiki, labelEdit(wiki, one(wiki), 0, '日落', ''));
  assert.equal(alias, '![[图.png|日落]]');
  assert.equal(apply(alias, labelEdit(alias, one(alias), 0, '', '')), wiki);
  assert.throws(() => labelEdit(b, one(b), 0, '标题', ''));
  assert.equal(apply(b, labelEdit(b, one(b), 0, '', '浅滩')), b + '\n\n*浅滩*');
});
