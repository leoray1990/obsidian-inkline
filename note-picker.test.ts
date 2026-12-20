import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { App } from 'obsidian';
import { addLink } from './edits';
import { NotePicker, suggestions } from './note-picker';

const app = {
  metadataCache: { getFirstLinkpathDest: (name: string) => name === 'Node.js' ? {} : null },
} as unknown as App;
function create(input: string, label = '详情') {
  const values = new NotePicker(app, '示例.md').values(input, label);
  return addLink(label, { from: 0, to: label.length }, values)[0].insert;
}

test('internal targets, new notes, fragments and explicit wikilinks preserve the selection', () => {
  assert.equal(create('随手记'), '[[随手记|详情]]');
  assert.equal(create('资料/设计 方案#^intro'), '[[资料/设计 方案#^intro|详情]]');
  assert.equal(create('#本章'), '[[#本章|详情]]');
  assert.equal(create('README.md#说明'), '[[README.md#说明|详情]]');
  assert.equal(create('[[Node.js|旧名称]]'), '[[Node.js|详情]]');
  assert.equal(create('Node.js#API'), '[[Node.js#API|详情]]');
  assert.equal(create('[[不存在的笔记]]', ''), '[[不存在的笔记]]');
  assert.equal(create('[[资料/例子|显示名称]]', ''), '[[资料/例子|显示名称]]');
  assert.equal(create('详情'), '[[详情]]');
});

test('external input is usable without choosing a type or supplying a scheme', () => {
  assert.equal(create('https://example.org/a?q=1#end'), '[详情](https://example.org/a?q=1#end)');
  assert.equal(create('example.org/path(1)'), '[详情](<https://example.org/path(1)>)');
  assert.equal(create('www.example.com'), '[详情](https://www.example.com)');
  assert.equal(create('https://example.org/a b'), '[详情](<https://example.org/a b>)');
  assert.equal(create('//notes.example.org'), '[详情](https://notes.example.org)');
  assert.equal(create('localhost:8080/notes'), '[详情](https://localhost:8080/notes)');
  assert.equal(create('mail@example.com'), '[详情](mailto:mail@example.com)');
  assert.equal(create('obsidian://open?vault=v'), '[详情](obsidian://open?vault=v)');
  assert.equal(create('example.com', ''), '[example.com](https://example.com)');
});

test('auto detection retains link validation', () => {
  for (const bad of ['javascript:alert(1)', 'data:text/html,a', 'vbscript:1', 'A|B', '[[A', '两\n行', '   '])
    assert.throws(() => create(bad));
});

test('note options rank exact name, prefix, substring and folder and limit the result count', () => {
  const files = ['档案/行间/例子', '行间示例', '我的行间', 'B/行间', 'A/行间', '行间测试', '行间主要功能', 'Work/Plan']
    .map(s => ({ path: s + '.md', basename: s.split('/').pop()! }));
  const paths = (q: string) => suggestions(files, q).map(x => x.file.path);
  assert.deepEqual(paths('[[行间#章节'), ['A/行间.md', 'B/行间.md', '行间测试.md', '行间示例.md', '行间主要功能.md']);
  assert.deepEqual(paths('work/PLAN.md'), ['Work/Plan.md']);
  assert.deepEqual(paths('档案'), ['档案/行间/例子.md']);
  assert.deepEqual(paths('#标题'), []);
});
