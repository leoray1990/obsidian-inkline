import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { App, TFile } from 'obsidian';
import { parse } from './parser';
import { imagePath, linkMarkdown, linkTitle, openTarget, resolveLocal } from './link-target';
import { linkTarget } from './note-picker';

const path = '文章/今日.md';
const folder = '/Users/test/我的笔记';
const files = [path, '文章/照片.png', '附件/照片.png', '附件/带 空格.pdf', '记录.md', '附件/材料.docx'];
function fixture() {
  const log: unknown[] = [];
  const lookup = (p: string) => files.includes(p) ? { path: p } : null;
  const app = {
    vault: { getFileByPath: lookup, adapter: { getFullPath: (p: string) => folder + '/' + p } },
    metadataCache: { getFirstLinkpathDest: (p: string) =>
      lookup(p) || lookup(p + '.md') || (p === '照片.png' ? lookup('附件/照片.png') : null) },
    workspace: { getLeaf: () => ({
      openFile: (f: TFile, state: object) => log.push(['vault', f.path, state]),
    }) },
    openWithDefaultApp: (p: string) => log.push(['system', p]),
  } as unknown as App;
  const win = {
    open: (url: string) => log.push(['web', url]),
    require: () => ({ shell: { openPath: async (p: string) => { log.push(['file', p]); return ''; } } }),
  } as unknown as Window;
  return { app, win, log };
}
function link(raw: string) {
  const tokens = parse(raw);
  const t = tokens[0];
  assert.ok(t && t.target, raw);
  return t;
}

test('plain addresses and unaliased notes expose only Copy Link', () => {
  for (const s of ['https://example.org', '[[记录]]', '<https://example.org>', '[](https://example.org)',
    '[https://example.org](https://example.org)'])
    assert.equal(linkTitle(s, parse(s), link(s)), '');
});

test('copy title strips formatting, Markdown retains original destination and optional tooltip', () => {
  const { app } = fixture();
  const source = '[**例子**](<https://example.org/a(b)> "提示")';
  const t = link(source);
  const title = linkTitle(source, parse(source), t);
  assert.equal(title, '例子');
  assert.equal(linkMarkdown(app, path, source, t, title), source);
  const tooltip = '[](https://example.org "标题")';
  assert.equal(linkTitle(tooltip, parse(tooltip), link(tooltip)), '标题');
  assert.equal(linkMarkdown(app, path, tooltip, link(tooltip), '标题'), '[标题](https://example.org)');
});

test('aliased wikilinks produce a portable Markdown link to the resolved note', () => {
  const { app } = fixture();
  const raw = '[[记录#章节|显示名]]';
  const title = linkTitle(raw, parse(raw), link(raw));
  assert.equal(title, '显示名');
  const md = linkMarkdown(app, path, raw, link(raw), title);
  assert.equal(decodeURIComponent(md), '[显示名](../记录.md#章节)');
  assert.equal(resolveLocal(app, path, link(md))?.file?.path, '记录.md');
});

test('local PDF links retain page, relative path and percent decoding', async () => {
  const { app, win, log } = fixture();
  for (const raw of ['[资料](../附件/带%20空格.pdf#page=2)', '[文件](<../附件/带 空格.pdf#page=2>)',
    'file:///Users/test/我的笔记/附件/带%20空格.pdf#page=2'])
    await openTarget(app, path, link(raw), win);
  assert.deepEqual(log, Array(3).fill(['vault', '附件/带 空格.pdf', { eState: { subpath: '#page=2' } }]));
});

test('only explicit open routes named attachments, external documents and local anchors', async () => {
  const { app, win, log } = fixture();
  for (const raw of ['[[附件/材料.docx]]', 'file:///Users/test/a%20b.pdf', '[报告](</tmp/报告 2.xlsx>)',
    '[[#章节]]', '[主页](https://example.org)']) await openTarget(app, path, link(raw), win);
  assert.deepEqual(log, [
    ['system', '附件/材料.docx'], ['file', '/Users/test/a b.pdf'], ['file', '/tmp/报告 2.xlsx'],
    ['vault', path, { eState: { subpath: '#章节' } }], ['web', 'https://example.org'],
  ]);
  assert.equal(linkTarget('报告.docx', () => false).wiki, true);
  assert.equal(linkTarget('/tmp/报告.docx', () => false).wiki, false);
});

test('unresolved notes never create a file or open arbitrary programs', async () => {
  const { app, win, log } = fixture();
  for (const raw of ['[[不存在]]', 'file:///tmp/script.sh', 'file://host/report.pdf',
    'file:///tmp/foo%00.pdf', '[例](javascript:invalid)', '[例](../../out.pdf)'])
    await assert.rejects(openTarget(app, path, link(raw), win));
  await assert.rejects(openTarget(app, path, link('file:///tmp/资料.pdf'), {} as Window));
  assert.deepEqual(log, []);
});

test('image paths use note-relative and actual device paths, preserving original embed and width', () => {
  const { app } = fixture();
  const raw = '![[照片.png|240]]';
  const wiki = link(raw);
  assert.equal(imagePath(app, path, wiki, 'relative'), '../附件/照片.png');
  assert.equal(imagePath(app, path, wiki, 'absolute'), folder + '/附件/照片.png');
  assert.equal(raw.slice(wiki.from, wiki.to), raw);
  assert.equal(imagePath(app, path, link('![图](照片.png)'), 'relative'), '照片.png');
  assert.equal(imagePath(app, path, link('![图](../附件/照片.png)'), 'relative'), '../附件/照片.png');
  assert.throws(() => imagePath(app, path, link('![图](https://example.org/img.png)'), 'absolute'));
});

test('mobile native paths are used instead of an adapter-relative directory', () => {
  const { app } = fixture();
  Object.assign(app.vault.adapter, { getNativePath: (p: string) =>
    'file:///storage/emulated/0/Vault%20A/' + encodeURI(p) });
  assert.equal(imagePath(app, path, link('![[附件/照片.png]]'), 'absolute'),
    '/storage/emulated/0/Vault A/附件/照片.png');
});
