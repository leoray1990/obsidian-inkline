import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from './parser';
import { addLink, batchTable, bodyText, calloutText, format, tableData, update } from './edits';
import type { Edit, Kind, Span } from './model';

function apply(source: string, edits: Edit[]) {
  let result = '',
    last = 0;
  for (const { from, to, insert } of edits) {
    assert.ok(last <= from && from <= to && to <= source.length, 'ordered, disjoint edits');
    result += source.slice(last, from) + insert;
    last = to;
  }
  return result + source.slice(last);
}
function token(s: string, k: Kind) {
  const t = parse(s).find((t) => t.kind === k);
  assert.ok(t, 'missing ' + k + ' in ' + s);
  return t;
}
function edit(s: string, k: Kind, a: string, v?: Record<string, string>) {
  return apply(s, update(s, parse(s), token(s, k), a, v));
}
function style(s: string, k: Kind | 'clear', sel: string | number | Span, color?: string) {
  const range =
    typeof sel === 'number'
      ? { from: sel, to: sel }
      : typeof sel === 'string'
        ? { from: s.indexOf(sel), to: s.indexOf(sel) + sel.length }
        : sel;
  return apply(s, format(s, parse(s), range, k, color));
}
test('nested toggle at caret removes one layer or clears only appearance', () => {
  assert.equal(style('***中国***', 'bold', 3), '*中国*');
  assert.equal(style('***中国***', 'italic', 3), '**中国**');
  assert.equal(style('***中国***', 'clear', 4), '中国');
  assert.equal(style('==🔵**abc**==', 'bold', 6), '==🔵abc==');
  assert.equal(style('==🔵**abc**==', 'highlight', 6, '🟢'), '==🟢**abc**==');
  assert.equal(style('==🔵**abc**==', 'highlight', 6, ''), '==**abc**==');
  assert.equal(style('==🔵**abc**==', 'clear', 6), 'abc');
  assert.equal(style('**[==标题==](x)**', 'clear', 6), '[标题](x)');
  assert.equal(style('**[==标题==](x)**', 'bold', 6), '[==标题==](x)');
  assert.equal(style('==abc😀==', 'highlight', 'abc😀'), 'abc😀');
  assert.equal(style('<u>abc</u>', 'underline', 4), 'abc');
});
test('selection preserves wrappers and surrounding text', () => {
  assert.equal(style('头 abc 尾', 'highlight', ' abc ', '🔴'), '头 ==🔴abc== 尾');
  assert.equal(style('**甲乙丙**', 'bold', '乙'), '**甲**乙**丙**');
  assert.equal(style('**甲乙丙**', 'clear', '甲乙'), '甲乙**丙**');
  assert.equal(style('**a b c**', 'bold', 'b'), '**a** b **c**');
  assert.equal(style('***abc***', 'italic', 'abc'), '**abc**');
  assert.equal(style('***abc***', 'clear', 'abc'), 'abc');
  assert.equal(style('==**abc**==', 'highlight', 'abc'), '**abc**');
  assert.equal(style('**abc**', 'italic', 'abc'), '***abc***');
  assert.equal(style('**abc**', 'code', 3), '**`abc`**');
  assert.equal(style('[text](https://e)', 'bold', 2), '**[text](https://e)**');
  assert.equal(style('[[note|name]]', 'italic', 9), '*[[note|name]]*');
  assert.equal(style('one **two** ~~three~~', 'clear', 'one **two** ~~three~~'), 'one two three');
  assert.throws(() => style('**hello** there', 'bold', 'hello** the'));
  assert.throws(() => style('[[note|name]]', 'italic', 'nam'));
  assert.equal(style('`*a*`', 'bold', 2), '**`*a*`**');
  assert.throws(() => style('`*a*`', 'bold', 'a'));
  assert.equal(style('==**abc**==', 'clear', 'b'), '==**a**==b==**c**==');
  assert.equal(style('__abc__', 'bold', 'b'), '**a**b**c**');
  assert.throws(() => style('***abc***', 'bold', 'b'));
  assert.throws(() => style('前\n后', 'bold', '前\n后'));
});
test('link metadata, nested emphasis, URI and wiki targets', () => {
  const label = '[**站点**](<https://e/one two> "原说明")';
  assert.equal(edit(label, 'link', 'plain'), '**站点**');
  assert.equal(
    edit(label, 'link', 'edit', { target: 'https://e/three(3)' }),
    '[**站点**](<https://e/three(3)> "原说明")',
  );
  assert.equal(edit(label, 'link', 'edit', { text: '地[图]' }), '[地\\[图\\]](<https://e/one two> "原说明")');
  assert.equal(edit('[](target)', 'link', 'plain'), 'target');
  assert.equal(edit('[[A]]', 'wiki', 'edit', { text: 'B' }), '[[A|B]]');
  assert.equal(edit('[[A]]', 'wiki', 'edit', { target: 'B' }), '[[B]]');
  assert.equal(edit('[[A#^block|here]]', 'wiki', 'edit', { target: 'B#title' }), '[[B#title|here]]');
  assert.equal(edit('[[A#^block|here]]', 'wiki', 'plain'), 'here');
  assert.equal(edit('[[A]]', 'wiki', 'plain'), 'A');
  assert.throws(() => edit('[[A]]', 'wiki', 'edit', { target: 'x|y' }));
  assert.equal(
    edit('https://example.org', 'url', 'edit', { target: 'https://example.net' }),
    'https://example.net',
  );
  assert.throws(() => edit('https://example.org', 'url', 'plain'));
  assert.equal(
    apply('foo', addLink('foo', { from: 0, to: 3 }, { text: 'foo', target: 'bar', wiki: '1' })),
    '[[bar|foo]]',
  );
  assert.throws(() => addLink('foo', { from: 0, to: 3 }, { text: 'foo', target: 'javascript:alert(1)' }));
});
test('new links do not split existing objects', () => {
  const meta = { text: 'foo', target: 'bar' };
  assert.equal(apply('**foo**', addLink('**foo**', { from: 2, to: 5 }, meta)), '**[foo](bar)**');
  assert.throws(() => addLink('**foo** tail', { from: 2, to: 9 }, meta));
  assert.throws(() => addLink('a [foo](bar)', { from: 0, to: 5 }, meta));
  assert.throws(() => addLink('`foo`', { from: 1, to: 4 }, meta));
  const s = '| A |\n| --- |\n| foo |',
    i = s.indexOf('foo');
  assert.equal(
    apply(s, addLink(s, { from: i, to: i + 3 }, { ...meta, wiki: '1' })),
    s.replace('foo', '[[bar\\|foo]]'),
  );
  assert.equal(edit('`` `x` ``', 'code', 'edit', { text: '`x`' }), '`` `x` ``');
});
test('embedded files retain anchors and never become aliases for sizes', () => {
  assert.equal(edit('![[photo.png|240]]', 'embed', 'toLink'), '[[photo.png]]');
  assert.equal(edit('![[photo.png|240]]', 'embed', 'edit', { size: '80x100' }), '![[photo.png|80x100]]');
  assert.equal(edit('![[photo.png|240]]', 'embed', 'edit', { size: '' }), '![[photo.png]]');
  assert.equal(edit('![[map.pdf#page=3&height=500]]', 'embed', 'toLink'), '[[map.pdf#page=3&height=500]]');
  assert.equal(edit('![[note#^part|片段]]', 'embed', 'toLink'), '[[note#^part|片段]]');
  assert.equal(edit('![图片|123](a.png "注释")', 'image', 'toLink'), '[图片](a.png "注释")');
  assert.equal(edit('![图片|123](a.png)', 'image', 'edit', { size: '480' }), '![图片|480](a.png)');
  assert.equal(edit('![](a.png)', 'image', 'toLink'), '[a.png](a.png)');
  assert.equal(edit('A ![](a.png) B', 'image', 'remove'), 'A  B');
  assert.throws(() => edit('![[photo.png|240]]', 'embed', 'edit', { size: '-1' }));
});
test('literal delimiters and language changes', () => {
  assert.equal(edit('`x`', 'code', 'edit', { text: 'a`b' }), '``a`b``');
  assert.equal(edit('`**x**`', 'code', 'plain'), '\\*\\*x\\*\\*');
  assert.equal(edit('``x`y``', 'code', 'plain'), 'x\\`y');
  assert.equal(edit('```js\ncode\n```', 'fence', 'edit', { lang: '' }), '```\ncode\n```');
  assert.equal(edit('```js\ncode\n```', 'fence', 'edit', { text: 'a\n```\nb' }), '````js\na\n```\nb\n````');
  assert.equal(edit('~~~md\nx\n~~~', 'fence', 'edit', { lang: 'ts' }), '~~~ts\nx\n~~~');
  assert.equal(edit('    fn()', 'fence', 'plain'), 'fn()');
  assert.equal(edit('$$a+b$$', 'mathBlock', 'toggle'), '$a+b$');
  assert.equal(edit('前 $x$ 后', 'math', 'toggle'), '前 $$x$$ 后');
  assert.equal(edit('$$\na+b\n$$', 'mathBlock', 'toggle'), '$a+b$');
  assert.throws(() => edit('$$\na\nb\n$$', 'mathBlock', 'toggle'));
});
test('quoted fences keep quote levels outside copied, edited and converted content', () => {
  const s = '> [!tip] 标题\n> ```js\n> if (x) {\n>   x++\n>\n> }\n> ```\n> 后文';
  const code = 'if (x) {\n  x++\n\n}';
  assert.equal(bodyText(s, token(s, 'fence')), code);
  assert.equal(edit(s, 'fence', 'edit', { text: code }), s);
  assert.equal(edit(s, 'fence', 'edit', { lang: 'ts' }), s.replace('```js', '```ts'));
  assert.equal(edit(s, 'fence', 'plain'), '> [!tip] 标题\n> if (x) {\n>   x++\n>\n> }\n> 后文');
  const next = 'foo\n```\n> literal\n  nested\n';
  const changed = edit(s, 'fence', 'edit', { lang: 'md', text: next });
  assert.equal(changed, '> [!tip] 标题\n> ````md\n> foo\n> ```\n> > literal\n>   nested\n> \n> ````\n> 后文');
  assert.equal(bodyText(changed, token(changed, 'fence')), next);
  const nested = '> > ~~~\n> > > x\n> > y\n> > ~~~';
  assert.equal(bodyText(nested, token(nested, 'fence')), '> x\ny');
  assert.equal(edit(nested, 'fence', 'plain'), '> > \\> x\n> > y');
  assert.equal(edit(nested, 'fence', 'edit', { text: 'a\nb\nc' }), '> > ~~~\n> > a\n> > b\n> > c\n> > ~~~');
  assert.equal(edit('> ```\n> ```', 'fence', 'edit', { text: 'x' }), '> ```\n> x\n> ```');
  assert.equal(
    edit('> - ```\n>   x\n>   ```', 'fence', 'edit', { text: 'aa\nbb' }),
    '> - ```\n>   aa\n>   bb\n>   ```',
  );
  assert.throws(() =>
    update(nested.replace('> > y', '    y'), parse(nested), token(nested, 'fence'), 'plain'),
  );
});
test('callout body excludes header and preserves nested structures', () => {
  const s = '> [!tip|custom]-  标题\n> 一\n>\n> > 二\n>   - 三\n\n后文';
  const body = '一\n\n> 二\n  - 三';
  assert.equal(calloutText(s, token(s, 'callout')), body);
  assert.equal(edit(s, 'callout', 'edit', { text: body }), s);
  assert.equal(
    edit(s, 'callout', 'edit', { text: 'a\n\n> b\n  - c\nd' }),
    '> [!tip|custom]-  标题\n> a\n>\n> > b\n>   - c\n> d\n\n后文',
  );
  assert.equal(
    edit(s, 'callout', 'edit', { text: 'x', mark: 'info', title: '更新', fold: '+' }),
    '> [!info|custom]+  更新\n> x\n\n后文',
  );
  assert.equal(edit(s, 'callout', 'edit', { text: '' }), '> [!tip|custom]-  标题\n\n后文');
  const nested = '> > [!note]\n> > 一\n> > 二';
  assert.equal(calloutText(nested, token(nested, 'callout')), '一\n二');
  assert.equal(
    edit(nested, 'callout', 'edit', { text: '新\n> 子引用\n尾' }),
    '> > [!note]\n> > 新\n> > > 子引用\n> > 尾',
  );
  assert.equal(edit(nested, 'callout', 'plain'), '> 一\n> 二');
  assert.equal(edit(nested, 'callout', 'quote'), '> > 一\n> > 二');
  assert.equal(
    edit('> [!info]', 'callout', 'edit', { text: 'first\nsecond' }),
    '> [!info]\n> first\n> second',
  );
  assert.equal(bodyText('> one\n> > two', token('> one\n> > two', 'quote')), 'one\n> two');
});
test('headings, lists and callouts', () => {
  assert.equal(edit('## **标题** ##', 'heading', 'edit', { level: '3' }), '### **标题** ##');
  assert.equal(edit('标题\n---', 'heading', 'plain'), '标题');
  assert.equal(edit('- [ ] foo', 'task', 'toggle'), '- [x] foo');
  assert.equal(edit('- [?] foo', 'task', 'toggle'), '- [x] foo');
  assert.equal(edit('- [x] foo', 'task', 'bullet'), '- foo');
  assert.equal(edit('1. first', 'list', 'task'), '1. [ ] first');
  assert.equal(edit('- one\n  - two\n- three', 'list', 'indent'), '  - one\n    - two\n- three');
  assert.equal(edit('> [!tip]- abc\n> def', 'callout', 'quote'), '> abc\n> def');
  assert.equal(edit('> [!tip]-\n> def', 'callout', 'plain'), 'def');
  assert.equal(
    edit('> [!tip]- abc\n> def', 'callout', 'edit', { mark: 'note', fold: '+' }),
    '> [!note]+ abc\n> def',
  );
  assert.equal(edit('> abc\n> def', 'quote', 'callout'), '> [!info]\n> abc\n> def');
  assert.equal(edit('> abc\n> def', 'quote', 'plain'), 'abc\ndef');
});
test('footnotes, comments and tags', () => {
  const s = '第一处[^a] 第二处[^a]\n\n[^a]: abc\n  xyz';
  assert.equal(bodyText(s, token(s, 'footDef')), 'abc\nxyz');
  assert.equal(edit(s, 'foot', 'edit', { text: 'one\ntwo' }), '第一处[^a] 第二处[^a]\n\n[^a]: one\n  two');
  assert.equal(edit(s, 'foot', 'remove'), '第一处 第二处[^a]\n\n[^a]: abc\n  xyz');
  assert.throws(() => edit('题[^x]', 'foot', 'edit', { text: 'x' }));
  assert.equal(edit('注^[短注]', 'footInline', 'plain'), '注短注');
  assert.equal(edit('%%批注%%', 'comment', 'plain'), '批注');
  assert.equal(edit('<!--批注-->', 'comment', 'edit', { text: '新' }), '<!--新-->');
  assert.throws(() => edit('%%批注%%', 'comment', 'edit', { text: 'foo%%bar' }));
  assert.equal(edit('前 #项目/笔记', 'tag', 'plain'), '前 项目/笔记');
  assert.equal(edit('段落 ^foo', 'blockId', 'remove'), '段落 ');
  assert.throws(() => edit('---\ntags: []\n---\n笔记', 'frontmatter', 'remove'));
});
test('table edits escape pipes and protect adjacent rows', () => {
  const s = '| x | y |\n| --- | --- |\n| [[x\\|label]] | b |\n| c | d |';
  assert.deepEqual(tableData(s, token(s, 'table')), [
    ['x', 'y'],
    ['[[x|label]]', 'b'],
    ['c', 'd'],
  ]);
  assert.equal(
    edit(s, 'table', 'table', { op: 'cell', row: '1', col: '1', text: 'a|b' }),
    s.replace(' b ', ' a\\|b '),
  );
  assert.equal(
    edit(s, 'table', 'table', { op: 'center', row: '1', col: '1' }),
    s.replace('--- | ---', '--- | :---:'),
  );
  assert.equal(
    edit(s, 'table', 'table', { op: 'moveLeft', col: '1' }),
    '| y | x |\n| --- | --- |\n| b | [[x\\|label]] |\n| d | c |',
  );
  assert.throws(() => edit(s, 'table', 'plain'));
  assert.throws(() => edit(s, 'table', 'table', { op: 'up', row: '1' }));
  assert.throws(() => edit(s, 'table', 'table', { op: 'deleteRow', row: '0' }));
  assert.throws(() => edit(s, 'table', 'table', { op: 'deleteRow', row: '9' }));
});

test('one-column tables allow header edits, handle alignment and moving the selected row', () => {
  const s = '| 阶段 |\n| --- |\n| 设计 |\n| 开发 |';
  const cells = [0, 1, 2].map((row) => ({ row, col: 0 }));
  assert.equal(edit(s, 'table', 'table', { op: 'cell', row: '0', col: '0', text: '进度' }), s.replace('阶段', '进度'));
  assert.equal(apply(s, batchTable(s, token(s, 'table'), cells, 'center')), s.replace('---', ':---:'));
  assert.equal(edit(s, 'table', 'table', { op: 'up', row: '2' }), '| 阶段 |\n| --- |\n| 开发 |\n| 设计 |');
  assert.throws(() => edit(s, 'table', 'table', { op: 'deleteCol', col: '0' }));
});
test('table selection preserves unselected cells, escaped pipes and alignment row', () => {
  const s = '标题\n\n| A | B | C |\n| --- | --- | --- |\n| 甲 | x\\|y | 乙 |\n| 甲 | 乙 | 丙 |\n\n尾';
  const t = token(s, 'table'),
    cells = [
      { row: 1, col: 1 },
      { row: 2, col: 2 },
      { row: 2, col: 1 },
    ];
  assert.equal(
    apply(s, batchTable(s, t, cells, 'center')),
    s.replace('| --- | --- | --- |', '| --- | :---: | :---: |'),
  );
  assert.equal(apply(s, batchTable(s, t, cells, 'clear')), s.replace('x\\|y', '').replace('乙 | 丙', ' | '));
  assert.throws(() => batchTable(s, t, [...cells, { row: 3, col: 2 }], 'clear'));
});
