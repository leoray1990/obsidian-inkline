import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDocument } from './parser';
import { sectionAt, sectionsOf } from './section-state';
import { columnOptions, childColumns, defaultCuts, validCuts, validLayout } from './column-model';

const snapshot = (source: string) => ({ source, ...parseDocument(source), photos: [] });
function sample(...lines: string[]) {
  const source = lines.join('\n');
  const data = snapshot(source);
  const options = (needle: string) => columnOptions(data, source.indexOf(needle))
    .map(o => o.members.map(m => source.slice(m.start, m.end)).join(''));
  return { data, source, options };
}

test('peer windows are contiguous, scoped to the same parent, and keep all descendants', () => {
  const { data, source, options } = sample(
    '# 春', '开场', '## 甲', '### 窗', '- [x] 朝南', '   - 子项', '',
    ' ## 乙', '正文', '## 丙', '### 湖', '## 丁', '## 戊', '# 夏', '## 己', '# 秋',
  );
  assert.deepEqual(options('## 丙'), ['乙丙', '丙丁', '丙丁戊', '乙丙丁', '甲乙丙']);
  assert.deepEqual(options(' ## 乙'), options('## 乙'));
  assert.deepEqual(options('### 窗'), []);
  assert.deepEqual(options('## 己'), []);
  assert.deepEqual(options('## 戊'), ['丁戊', '丙丁戊']);
  assert.deepEqual(options('# 春'), ['春夏', '春夏秋']);
  const children = childColumns(data, 0)!;
  assert.equal(children.start, sectionAt(data, source.indexOf('## 甲'), false, true));
  assert.deepEqual(children.members.map(m => source.slice(m.start, m.end)), ['甲', '乙', '丙']);
  assert.equal(source.slice(children.start.from, children.members[2].to),
    '## 甲\n### 窗\n- [x] 朝南\n   - 子项\n\n ## 乙\n正文\n## 丙\n### 湖');
  assert.equal(childColumns(data, source.indexOf('## 乙')), undefined);
  assert.deepEqual(columnOptions(data, source.indexOf('正文')), []);
  assert.equal(sectionsOf(data), sectionsOf(data));
});

test('bare headings and mismatched direct levels never get swallowed between columns', () => {
  for (const middle of ['##', '## ', '#', '##    ###', '  ##\t###  ', '#    #']) {
    const { data, options } = sample('# 根', '## 甲', '正文', middle, '## 乙');
    assert.deepEqual(options('## 甲'), [], middle);
    assert.equal(childColumns(data, 0), undefined);
  }
  const { data, options } = sample('# 根', '### 子', '## 甲', '## 乙', '# 下文');
  assert.deepEqual(options('### 子'), []);
  assert.deepEqual(options('## 甲'), ['甲乙']);
  assert.equal(childColumns(data, 0), undefined);
});

test('headings in quoted text, fences, comments and YAML cannot be picked as peers', () => {
  const { options } = sample('---', '# 元', '---', '# 根', '## 甲', '', '> ## 引', '',
    '~~~md', '## 假', '## ###', '~~~', '', '%%', '## 注', '%%', '', '乙', '---', '');
  assert.deepEqual(options('## 甲'), ['甲乙']);
  for (const label of ['# 元', '## 假', '## 引', '## 注']) assert.deepEqual(options(label), []);
});

test('divider bounds and stored layouts reject non-finite, out-of-order and repeated members', () => {
  assert.deepEqual(defaultCuts(2), [50]);
  assert.deepEqual(defaultCuts(3), [33.33, 66.67]);
  assert.equal(validCuts(2, [31]), true);
  assert.equal(validCuts(2, [69]), true);
  assert.equal(validCuts(3, [24, 76]), true);
  for (const cuts of [[NaN], [Infinity], [30], [70], ['50'], [], [40, 70], null]) {
    assert.equal(validCuts(2, cuts), false);
  }
  for (const cuts of [[NaN, Infinity], [23, 50], [50, 30], [41, 60], [50, 77]]) {
    assert.equal(validCuts(3, cuts), false);
  }
  assert.equal(validLayout('a-a', { keys: ['a-a', 'a-a'], cuts: [50] }), false);
  assert.equal(validLayout('a-a', { keys: ['a-b', 'a-c'], cuts: [50] }), false);
  assert.equal(validLayout('a-a', { keys: ['a-a', 'a-c'], cuts: [50] }), true);
});
