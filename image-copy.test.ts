import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { App } from 'obsidian';
import type { Token } from './model';
import { copyImage } from './image-copy';

const png = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64',
));
const local = '附件/测试.png';
const remote = 'https://example.invalid/remote.png';

// No DOM, real clipboard, network or vault required.
function fixture(target = local, failure = '') {
  const events: string[] = [];
  const written: Blob[] = [];
  const token = { target, kind: target === remote ? 'image' : 'embed' } as Token;
  const file = { path: target, extension: target.split('.').pop() };
  const lookup = (name: string) => name === target && target !== remote ? file : null;
  const app = {
    metadataCache: { getFirstLinkpathDest: lookup },
    vault: {
      getFileByPath: lookup,
      readBinary: async (found: unknown) => {
        assert.equal(found, file);
        events.push('read');
        if (failure === 'read') throw Error('missing');
        return file.extension === 'png' ? png.buffer : new ArrayBuffer(12);
      },
    },
  } as unknown as App;
  class Item {
    constructor(readonly data: Record<string, Promise<Blob> | Blob>) {
      if (failure === 'legacy' && !(data['image/png'] instanceof Blob)) throw TypeError();
    }
  }
  const clipboard = {
    async write([item]: Item[]) {
      events.push('write');
      if (failure === 'denied') throw Error('denied');
      assert.deepEqual(Object.keys(item.data), ['image/png']);
      written.push(await item.data['image/png']);
    },
  };
  const img = {
    complete: true, naturalWidth: 640, naturalHeight: 480,
    async decode() { if (failure === 'decode') throw Error('decode'); },
    removeAttribute() {},
  };
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({
      drawImage: (src: unknown, x: number, y: number, w: number, h: number) => {
        assert.equal(src, img);
        assert.deepEqual([x, y, w, h], [0, 0, 640, 480]);
        events.push('draw');
      },
    }),
    toBlob: (done: (b: Blob | null) => void, type: string) => {
      if (failure === 'tainted') throw new DOMException('tainted', 'SecurityError');
      done(failure === 'empty' ? null : new Blob([png], { type }));
    },
  };
  const win = {
    Blob, ClipboardItem: Item,
    navigator: { clipboard: failure === 'unsupported' ? undefined : clipboard },
    document: { createElement: (tag: string) => tag === 'canvas' ? canvas : img },
    URL: {
      createObjectURL() { events.push('create'); return 'blob:test'; },
      revokeObjectURL() { events.push('revoke'); },
    },
  } as unknown as Window;
  const copy = (visible = false) =>
    copyImage(app, '笔记.md', token, win, visible ? img as unknown as HTMLImageElement : undefined);
  return { events, written, canvas, img, copy };
}

test('PNG uses vault bytes, starts clipboard write in the click and avoids a canvas', async () => {
  const { copy, events, written } = fixture();
  const pending = copy(true);
  assert.deepEqual(events, ['read', 'write']);
  await pending;
  assert.equal(written[0].type, 'image/png');
  assert.deepEqual(new Uint8Array(await written[0].arrayBuffer()), png);
  assert.deepEqual(events, ['read', 'write']);
});

test('other image formats convert at natural size and release both canvas and URL', async () => {
  for (const target of ['图片.jpg', '图片.svg', '图片.webp']) {
    const { copy, events, written, canvas } = fixture(target);
    await copy();
    assert.deepEqual(events, ['read', 'write', 'create', 'draw', 'revoke']);
    assert.equal(written[0].type, 'image/png');
    assert.equal(canvas.width + canvas.height, 0);
  }
});

test('remote images use only the loaded preview and work with Blob-only implementations', async () => {
  const { copy, events, written } = fixture(remote, 'legacy');
  await copy(true);
  assert.deepEqual(events, ['draw', 'write']);
  assert.equal(written.length, 1);
  await assert.rejects(fixture(remote).copy(), /未找到图片/);
});

test('unsupported clipboard, denied permission and read failure never report success', async () => {
  const unsupported = fixture(local, 'unsupported');
  await assert.rejects(unsupported.copy(), /不支持复制图片/);
  assert.deepEqual(unsupported.events, []);
  await assert.rejects(fixture(local, 'denied').copy(), /剪贴板权限/);
  await assert.rejects(fixture(local, 'read').copy(), /无法读取图片/);
});

test('unloaded previews and oversized canvases do not produce placeholder images', async () => {
  const preview = fixture(remote);
  preview.img.complete = false;
  await assert.rejects(preview.copy(true), /尚未加载/);
  preview.img.complete = true;
  preview.img.naturalWidth = 8000;
  preview.img.naturalHeight = 6000;
  await assert.rejects(preview.copy(true), /图片过大/);
  assert.deepEqual(preview.written, []);
  assert.ok(!preview.events.includes('draw'));
});

test('failed conversion releases resources and never writes a text fallback', async () => {
  for (const failure of ['empty', 'tainted', 'decode']) {
    const { copy, canvas, written, events } = fixture('图片.jpg', failure);
    await assert.rejects(copy(), /转换|像素读取|无法读取/);
    assert.deepEqual(written, []);
    assert.equal(canvas.width + canvas.height, 0);
    assert.equal(events.at(-1), 'revoke');
  }
});
