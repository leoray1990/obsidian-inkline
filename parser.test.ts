import assert from 'node:assert/strict';
import { parse } from './parser';
import { names, Kind, Token } from './model';

let checks = 0;
const seen = new Set<Kind>();
function check(s: string, expected: Kind[]): Token[] {
  const list = parse(s);
  assert.deepEqual(
    list.map((t) => t.kind),
    expected,
    s,
  );
  for (const t of list) {
    seen.add(t.kind);
    assert.ok(
      0 <= t.from && t.from <= t.start && t.start <= t.end && t.end <= t.to && t.to <= s.length,
      JSON.stringify(t),
    );
    let prior = t.from;
    for (const h of t.hide) {
      assert.ok(prior <= h.from && h.from < h.to && h.to <= t.to, JSON.stringify(t));
      prior = h.to;
    }
  }
  checks++;
  return list;
}
function one(s: string, kind: Kind, body: string, meta: Partial<Token> = {}) {
  const [t] = check(s, [kind]);
  assert.equal(s.slice(t.start, t.end), body, s);
  for (const [key, v] of Object.entries(meta)) assert.equal(t[key as keyof Token], v, key + ' ' + s);
}

check('***重点*** __加粗__ _斜体_ ~~删除~~ ==标记==', [
  'italic',
  'bold',
  'bold',
  'italic',
  'strike',
  'highlight',
]);
check('**==甲 ~~乙~~==**', ['bold', 'highlight', 'strike']);
check('参考**[笔记](url)**了解', ['bold', 'link']);
check('中文**重点。**后文与__粗体__下划线和_斜体_连续', ['bold', 'bold', 'italic']);
check('snake_case_column', []);
check('**甲**[笔记](url)**乙**', ['bold', 'link', 'bold']);
check('**甲**[[笔记]]**乙**', ['bold', 'wiki', 'bold']);
for (const color of ['🔴', '🟠', '🟡', '🟢', '🔵', '🟣'])
  one('==' + color + '内容🌟==', 'highlight', '内容🌟', { color });
one('==普通🔴==', 'highlight', '普通🔴', { color: undefined });
check('<u>注</u> <s>删</s> <del>弃</del> <b>粗</b> <em>斜</em>', [
  'underline',
  'strike',
  'strike',
  'bold',
  'italic',
]);
check('<div id="abc">\n**literal**\n</div>', ['html']);
check('\\*\\*普通\\*\\* 1\\. 例', ['escape', 'escape', 'escape', 'escape', 'escape']);
check('**未结束 ==文字 ~~半段 [链接](xx', []);
check('文字 %%未结束\n\n\x60\x60\x60js\nconst x="%%"\n\x60\x60\x60', ['fence']);
one('%%第一段\n\n**隐藏**\n末段%%', 'comment', '第一段\n\n**隐藏**\n末段');
one('<!--**注释**-->', 'comment', '**注释**', { mark: '<!--' });
one(
  '\x60\x60 \x60literal\x60 [link](target) **bold** \x60\x60',
  'code',
  '\x60literal\x60 [link](target) **bold**',
  { mark: '\x60\x60' },
);
one('$x_y = **b** + \\$f$', 'math', 'x_y = **b** + \\$f');
one('$$\nX\n\nY\n$$', 'mathBlock', 'X\n\nY');
check('价格 $2 和 $5', []);
check('先写 $x 后面的 **加粗**', ['bold']);
one(
  '\x60\x60\x60\x60mermaid abc\n\x60\x60\x60js\n**代码**\n\x60\x60\x60\n\x60\x60\x60\x60',
  'fence',
  '\x60\x60\x60js\n**代码**\n\x60\x60\x60',
  { mark: '\x60\x60\x60\x60', lang: 'mermaid' },
);
one('~~~query\ntag:#笔记\n~~~', 'fence', 'tag:#笔记', { mark: '~~~', lang: 'query' });
one('    foo\n    bar', 'fence', '    foo\n    bar', { mark: '', lang: '' });
check('\x60\x60\x60js\n**literal**', []);
check('~~~js\n**literal**\n\x60\x60\x60', []);

const [link] = check('🙂[**说明**](<https://foo.com/file a> "话题")', ['link', 'bold']);
assert.equal(link.from, 2);
assert.equal(link.target, 'https://foo.com/file a');
assert.equal(link.title, '话题');
one('[示例](https://test.com/path(y)?u=__test__#foo)', 'link', '示例', {
  target: 'https://test.com/path(y)?u=__test__#foo',
});
one('![](pic.png)', 'image', '', { target: 'pic.png' });
one('![图|200x400](<my folder/img.png> "说明")', 'image', '图', {
  target: 'my folder/img.png',
  size: '200x400',
  title: '说明',
});
one('![[a.pdf#page=3|240]]', 'embed', 'a.pdf#page=3', { target: 'a.pdf#page=3', size: '240' });
one('![[视图.base#列表]]', 'embed', '视图.base#列表', { target: '视图.base#列表' });
one('[[笔记#^id|别名]]', 'wiki', '别名', { target: '笔记#^id' });
one('[[#标题]]', 'wiki', '#标题', { target: '#标题' });
one('<https://test.com/path>', 'url', 'https://test.com/path');
one('https://example.com/file_', 'url', 'https://example.com/file_');
one('https://example.com/?token=abc==', 'url', 'https://example.com/?token=abc==');
check('**==https://example.com==**', ['bold', 'highlight', 'url']);
check('https://abc.cn/path__xx__?a=b#tag。 me@abc.com obsidian://open?vault=abc', ['url', 'url', 'url']);
check('#项目/笔记 #123 ^abc-1', ['tag', 'blockId']);
one('[^a]', 'foot', 'a', { target: 'a' });
one('[^a]: 第一行\n    第二行\n\n下段', 'footDef', '第一行\n    第二行', { target: 'a' });
one('^[说明 [内链](a)]', 'footInline', '说明 [内链](a)');

check('---\nkey: **x**\n---\n**文本**', ['frontmatter', 'bold']);
check('---\n---\n文字\n---', ['frontmatter', 'heading']);
for (let level = 1; level <= 6; level++) one('#'.repeat(level) + ' 标题 ##', 'heading', '标题', { level });
one('标题\n===', 'heading', '标题', { level: 1 });
check('---\n\n***\n\n___', ['rule', 'rule', 'rule']);
for (const mark of ['-', '+', '*', '1.', '3)']) one('  ' + mark + ' 示例', 'list', '示例', { from: 2, mark });
for (const mark of [' ', 'x', '?', '-']) one('- [' + mark + '] 示例', 'task', '示例', { mark });
const quote = '> [!tip]- 标题\n> **话题**\n> - [x] 事项';
const [callout] = check(quote, ['callout', 'bold', 'task']);
assert.deepEqual(
  callout.hide.map(({ from, to }) => quote.slice(from, to)),
  ['> [!tip]- ', '> ', '> '],
);
assert.equal(callout.title, '标题');
assert.equal(callout.mark, 'tip');
check('> 引用\n> > 内部\n> > 第二行', ['quote', 'quote']);
const row = '| A | B |\n| --- | --- |\n| [[笔记\\|别名]] | **x** |';
const [table, wiki] = check(row + '\n下方正文', ['table', 'wiki', 'bold']);
assert.equal(table.to, row.length);
assert.equal(wiki.target, '笔记');
assert.equal(row.slice(wiki.start, wiki.end), '别名');
assert.deepEqual(
  Object.keys(names).filter((kind) => !seen.has(kind as Kind)),
  [],
);
console.log('Parser passed ' + checks + ' examples across ' + seen.size + ' token types.');
