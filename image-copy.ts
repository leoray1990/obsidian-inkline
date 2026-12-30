import type { App } from 'obsidian';
import type { Token } from './model';
import { resolveLocal } from './link-target';

const PNG = 'image/png';
const signature = [137, 80, 78, 71, 13, 10, 26, 10];
type Host = Window & typeof globalThis;
class ImageError extends Error {}

/** Export native pixels, never the width of the resized Markdown preview. */
async function pixels(win: Window, image: HTMLImageElement): Promise<Blob> {
  const { naturalWidth: width, naturalHeight: height } = image;
  if (!image.complete || !width || !height) throw new ImageError('图片尚未加载完成。');
  // An RGBA canvas alone would take over 128 MiB. Never silently downscale.
  if (width * height > 32 * 1024 * 1024) throw new ImageError('图片过大，无法按原尺寸复制。');
  const canvas = win.document.createElement('canvas');
  try {
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new ImageError('当前设备无法转换图片。');
    context.drawImage(image, 0, 0, width, height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, PNG));
    if (!blob?.size || blob.type !== PNG) throw new ImageError('无法将这张图片转换为 PNG。');
    return blob;
  } catch (error) {
    if ((error as Error)?.name === 'SecurityError')
      throw new ImageError('系统限制了这张图片的像素读取，可复制图片地址或 Markdown。');
    throw error;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function imagePng(app: App, path: string, t: Token, win: Host, image?: HTMLImageElement) {
  const file = resolveLocal(app, path, t)?.file;
  if (!file) {
    // Reuse only the clicked preview. Do not refetch a remote URL or read an external file.
    if (!image) throw new ImageError('未找到图片，请在图片加载后重试。');
    return pixels(win, image);
  }
  const bytes = await app.vault.readBinary(file);
  const header = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, signature.length));
  if (bytes.byteLength >= 33 && signature.every((value, i) => header[i] === value))
    return new win.Blob([bytes], { type: PNG });

  // Decode the original file, including SVG. Release the temporary URL even
  // when decoding fails or the device runs out of canvas memory.
  const ext = file.extension.toLowerCase();
  const type = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' ? 'image/jpeg' : 'image/' + ext;
  const original = win.document.createElement('img');
  const url = win.URL.createObjectURL(new win.Blob([bytes], { type }));
  try {
    original.src = url;
    await original.decode();
    return await pixels(win, original);
  } finally {
    original.removeAttribute('src');
    win.URL.revokeObjectURL(url);
  }
}

export async function copyImage(
  app: App, path: string, token: Token, win: Window, image?: HTMLImageElement,
): Promise<void> {
  const host = win as Host;
  const { ClipboardItem: Item, navigator: { clipboard } } = host;
  if (!clipboard?.write || !Item || Item.supports?.(PNG) === false)
    throw Error('当前设备不支持复制图片，可复制图片路径或 Markdown。');

  // Give the browser a pending PNG during the user gesture. Awaiting the
  // file read first would lose clipboard permission in some mobile WebViews.
  const data = imagePng(app, path, token, host, image).catch(error => {
    if (error instanceof ImageError) throw error;
    throw new ImageError('无法读取图片，请检查文件是否存在、格式是否受支持。');
  });
  try {
    let item: ClipboardItem;
    try {
      item = new Item({ [PNG]: data });
    } catch {
      // Older ClipboardItem implementations accept only concrete Blobs.
      item = new Item({ [PNG]: await data });
    }
    await Promise.all([data, clipboard.write([item])]);
  } catch (error) {
    // A synchronous native error may precede a failed decode.
    void data.catch(() => {});
    if (error instanceof ImageError) throw error;
    throw Error('图片未复制，请检查剪贴板权限或改用复制图片路径。');
  }
}
