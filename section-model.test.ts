import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Span } from './model';
import { parseDocument } from './parser';
import { outline, splitEntry, type Branch } from './section-model';

function sample(...lines: string[]) {
  const source = lines.join('\n');
  const doc = parseDocument(source);
  const data = outline(source, doc.tokens, doc);
  const text = (n: Branch) => source.slice(n.start, n.end);
  const raw = (s: Span) => source.slice(s.from, s.to);
  return { ...data, source, doc, text, raw };
}

test('tabs use actual direct children, leaving introductions, duplicate titles and outside text intact', () => {
  const { headings, source, text, raw } = sample(
    '标题之前', '', '# 旅程', '序言', '', '## 出发 ##  ', '  正文  ', '', '#### 细节', '- 装备',
    '', '## 出发', '返程', '', '', '# 下一章', '末尾', '',
  );
  const [root, first, nested, second, peer] = headings;
  assert.deepEqual(headings.map(text), ['旅程', '出发', '细节', '出发', '下一章']);
  assert.deepEqual(root.kids.map(text), ['序言', '出发', '出发']);
  assert.equal(root.kids[1], first);
  assert.equal(first.kids[1], nested);
  assert.equal(root.kids[2], second);
  assert.equal(text(first.kids[0]), '正文');
  assert.equal(raw(first), '## 出发 ##  \n  正文  \n\n#### 细节\n- 装备');
  assert.equal(raw(nested), '#### 细节\n- 装备');
  assert.equal(raw(second), '## 出发\n返程');
  assert.equal(raw(peer), '# 下一章\n末尾');
  assert.equal(source.slice(root.to, peer.from), '\n\n\n');
  assert.equal(source.slice(first.to, second.from), '\n\n');
});

test('non-editable containers never create phantom headings or independent timelines', () => {
  const { headings, lists, text, raw } = sample(
    '---', 'aliases:', '# 假标题', '- 伪列表', '---',
    '# 主题', '', '> [!note] 引用', '> ## 引用标题', '> - [ ] 任务', '',
    '| 第一列 | 第二列 |', '| --- | --- |', '| ## 表内 | - 任务 |', '',
    '```md', '- [ ] 代码', '## 代码', '```', '',
    '%%', '', '## 注释', '- [ ] 注释', '', '%%', '',
    '## 真实', '', '~~~js', '## 仍在未闭合围栏', '- 假列表', '', '',
  );
  assert.deepEqual(headings.map(text), ['主题', '真实']);
  assert.deepEqual(lists, []);
  assert.deepEqual(headings[0].kids.map(k => k.token?.kind), ['callout', 'table', 'fence', 'comment', 'heading']);
  assert.equal(headings[1].kids[0].kind, 'block');
  assert.equal(raw(headings[1].kids[0]), '~~~js\n## 仍在未闭合围栏\n- 假列表');
});

test('Setext, compact images, display equations and bare heading boundaries preserve source spans', () => {
  const { headings, text, raw } = sample(
    '旅程', '===', '', '  ![灯塔](tower.jpg "原图")  ', '![[海湾.png|300]]', '![[草稿]]', '',
    '日落', '---', '', '$$', 'A = 3', '$$', '', '# ', '其他内容', '## 下一节',
  );
  const [root, sunset] = headings;
  assert.deepEqual(headings.map(text), ['旅程', '日落', '下一节']);
  assert.equal(root.level, 1);
  assert.deepEqual(root.kids.map(k => k.kind), ['image', 'image', 'block', 'heading']);
  assert.equal(text(root.kids[0]), '灯塔');
  assert.equal(raw(root.kids[0]), '  ![灯塔](tower.jpg "原图")  ');
  assert.equal(root.kids[1].token?.size, '300');
  assert.equal(root.to, sunset.to);
  assert.equal(raw(sunset), '日落\n---\n\n$$\nA = 3\n$$');
});

test('a run owns its sublists, continuation lines and local blocks, never a neighboring list', () => {
  const { headings, lists, text, raw } = sample(
    '# 日程', '- [x] 准备 | 带相机', '   - 子项', '  - 同级', '    续行',
    '', '  # 列表内标题', '', '- [ ] 傍晚 | 拍摄', '  > 提醒', '', '1. 到达', '2. 离开',
    '', '间隔正文', '', '- [ ] 返程 | 回家', '', '## 后记',
  );
  assert.deepEqual(headings.map(text), ['日程', '后记']);
  assert.equal(lists.length, 3);
  const [a, b, c] = lists;
  assert.deepEqual(a.items.map(text), ['准备 | 带相机', '傍晚 | 拍摄']);
  assert.equal(a.items[0], headings[0].kids[0]);
  assert.equal(a.items[0].token?.mark, 'x');
  assert.deepEqual(a.items[0].kids.map(k => k.kind), ['list', 'list', 'block']);
  assert.equal(text(a.items[0].kids[1].kids[0]), '续行');
  assert.equal(a.items[1].kids[0].token?.kind, 'quote');
  assert.equal(a.to, a.items[1].to);
  assert.equal(raw(b), '1. 到达\n2. 离开');
  assert.equal(raw(c), '- [ ] 返程 | 回家');
});

test('time labels are arbitrary and the delimiter is literal, single-use and whitespace-sensitive', () => {
  const { lists, source, raw } = sample(
    '- [ ] 🌅 蓝调时刻 | 记录 | 光轨', '- [x] 稍后|继续', '- 日出 :: 拍照 :: 返程',
    '- [ ] 只有标签 | ', '- [ ] | 只有正文', '- [ ] 计划.*结束',
  );
  const fields = (i: number, separator = ' | ') => {
    const match = splitEntry(source, lists[0].items[i], separator);
    if (match) return [raw(match.label), raw(match.body)];
  };
  assert.deepEqual(fields(0), ['🌅 蓝调时刻', '记录 | 光轨']);
  assert.equal(fields(1), undefined);
  assert.deepEqual(fields(1, '|'), ['稍后', '继续']);
  assert.deepEqual(fields(2, ' :: '), ['日出', '拍照 :: 返程']);
  assert.equal(fields(3), undefined);
  assert.equal(fields(4), undefined);
  assert.deepEqual(fields(5, '.*'), ['计划', '结束']);
  assert.equal(fields(0, ''), undefined);
  assert.equal(fields(0, '\n'), undefined);
});

test('timeline edits preserve markers, destinations, escaped pipes and the rest of the list', () => {
  const { source, raw, lists } = sample(
    '- [ ] [[计划|别名]] | [详情](https://example.org/path?a=1)', '- `a | b` | 代码',
    '- **🌄 | 🏔** | 图片', '- [a | b](./a.jpg) | 链接', '- 左\\|右|内容', '- [[计划|别名]]',
  );
  const [task, ...items] = lists[0].items;
  const entry = splitEntry(source, task, '|')!;
  assert.equal(raw(entry.label), '[[计划|别名]] ');
  assert.equal(source.slice(0, entry.label.from) + '出行 ' + source.slice(entry.label.to),
    source.replace('[[计划|别名]]', '出行'));
  assert.deepEqual(items.map(item => {
    const fields = splitEntry(source, item, '|');
    return fields && raw(fields.body);
  }), [' 代码', ' 图片', ' 链接', '内容', undefined]);
});

test('token-only access keeps the same ordinary tree without requiring another parse', () => {
  const { source, doc, headings, lists } = sample(
    '# 章节', '## 计划', '- [x] 准备 | 检查', '  - 包', '- 傍晚 | 出发', '', '## 记录', '正文',
  );
  assert.deepEqual(outline(source, doc.tokens), { headings, lists });
  assert.deepEqual(outline('', []), { headings: [], lists: [] });
});
