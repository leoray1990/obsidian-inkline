import type { App, TFile } from 'obsidian';
import type { Token } from './model';
import { visibleText } from './section-text';

type Local = { file?: TFile; absolute?: string; subpath: string };
type Paths = {
  getNativePath?(path: string): string;
  getFullPath?(path: string): string;
};

const drive = /^[a-z]:[\\/]/i;
const scheme = /^[a-z][a-z\d+.-]*:/i;
const controls = /[\x00-\x1f\x7f]/;
const systemDocument = /\.(?:pdf|txt|md|markdown|rtf|docx?|xlsx?|pptx?|csv|tsv|odt|ods|odp|key|numbers|pages|epub|png|jpe?g|gif|webp|avif|bmp|tiff?|heic|svg|mp[34]|wav|m4a|mov)$/i;
const office = /\.(?:rtf|docx?|xlsx?|pptx?|odt|ods|odp|key|numbers|pages|epub)$/i;

function decode(s: string) {
  try { return decodeURIComponent(s); } catch { return s; }
}
function localFileUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'file:' || url.host || /%(?:2f|5c)/i.test(url.pathname))
    throw Error('仅支持本机文件路径。');
  return decode(url.pathname).replace(/^\/([a-z]:\/)/i, '$1');
}

/** The Android adapter's full path can be relative to shared storage.
 * Prefer its actual native file URI. Never invent a device-specific prefix. */
function absolutePath(app: App, path: string) {
  const adapter = app.vault.adapter as Paths | undefined;
  const native = adapter?.getNativePath?.(path);
  if (native && /^file:/i.test(native)) return localFileUrl(native);
  const full = adapter?.getFullPath?.(path);
  if (full && (full.startsWith('/') || drive.test(full))) return full;
}

function normalize(path: string) {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (!parts.pop()) return;
  }
  return parts.join('/');
}

function relative(from: string, to: string) {
  const a = from.split('/').slice(0, -1), b = to.split('/');
  let n = 0;
  while (n < a.length && n < b.length - 1 && a[n] === b[n]) n++;
  return '../'.repeat(a.length - n) + b.slice(n).join('/');
}

/** Resolve the clicked destination only. Split anchors before decoding so
 * "%23" in a filename can't be mistaken for a heading or PDF page. */
export function resolveLocal(app: App, path: string, token: Token): Local | undefined {
  const target = token.target?.trim() ?? '';
  const uri = /^file:/i.test(target);
  if (!target || (!uri && scheme.test(target) && !drive.test(target)) || target.startsWith('//')) return;
  const hash = target.indexOf('#');
  const raw = hash < 0 ? target : target.slice(0, hash);
  const wiki = token.kind === 'wiki' || token.kind === 'embed';
  const subpath = hash < 0 ? '' : wiki ? target.slice(hash) : decode(target.slice(hash));
  let name = uri ? localFileUrl(raw) : wiki ? raw : decode(raw.replace(/\\([()[\]<> ])/g, '$1'));
  if (controls.test(name) || controls.test(subpath) || /^[\\/]{2}/.test(name))
    throw Error('无效的本地路径。');
  name = name.replace(/\\/g, '/');
  let file: TFile | null = null;
  if (name.startsWith('/') || drive.test(name)) {
    const root = absolutePath(app, '')?.replace(/\\/g, '/').replace(/\/?$/, '/');
    if (root && name.startsWith(root)) {
      const within = normalize(name.slice(root.length));
      if (within) file = app.vault.getFileByPath(within);
    } else if (!uri && name.startsWith('/')) {
      // A slash-prefixed Markdown link may be relative to the vault root.
      const within = normalize(name);
      if (within) file = app.vault.getFileByPath(within);
    }
    if (!file) return { absolute: drive.test(name) ? name.replace(/\//g, '\\') : name, subpath };
  } else if (!name) {
    file = path ? app.vault.getFileByPath(path) : null;
  } else {
    const folder = path.slice(0, path.lastIndexOf('/') + 1);
    const within = normalize(folder + name);
    if (within && !wiki) file = app.vault.getFileByPath(within);
    if (!file && within) file = app.metadataCache.getFirstLinkpathDest(name, path);
    if (!file && within) file = app.vault.getFileByPath(within);
    if (!file && wiki && name.includes('%')) file = app.metadataCache.getFirstLinkpathDest(decode(name), path);
  }
  return file ? { file, absolute: absolutePath(app, file.path), subpath } : undefined;
}

export function imagePath(app: App, path: string, t: Token, mode: 'relative' | 'absolute') {
  const local = resolveLocal(app, path, t);
  if (mode === 'absolute' && local?.absolute) return local.absolute;
  if (mode === 'relative' && local?.file && path) return relative(path, local.file.path);
  if (mode === 'relative' && local?.absolute && path) {
    const current = absolutePath(app, path)?.replace(/\\/g, '/');
    const target = local.absolute.replace(/\\/g, '/');
    if (current && current.split('/')[0] === target.split('/')[0]) return relative(current, target);
  }
  throw Error('无法取得图片的' + (mode === 'relative' ? '相对' : '绝对') + '路径。');
}

export function linkTitle(source: string, tokens: Token[], t: Token) {
  if (t.kind === 'url' || (t.kind === 'wiki' && t.start === t.from + 2)) return '';
  const label = visibleText(source, tokens, { from: t.start, to: t.end }).label.trim();
  return label && label !== t.target ? label : t.title?.trim() || '';
}

export function linkMarkdown(app: App, path: string, source: string, t: Token, title: string) {
  if (t.kind === 'link' && t.start < t.end && source.slice(t.start, t.end) !== t.target)
    return source.slice(t.from, t.to);
  let dest = t.target || '';
  if (t.kind === 'wiki') {
    const local = resolveLocal(app, path, t);
    if (local?.file && path && !dest.startsWith('#'))
      dest = relative(path, local.file.path).split('/').map(encodeURIComponent).join('/') + local.subpath;
  }
  return '[' + title.replace(/[\\[\]]/g, '\\$&') + '](' + (/[\s()]/.test(dest) ? '<' + dest + '>' : dest) + ')';
}

type Shell = { openPath(path: string): Promise<string> };
type SystemApp = App & { openWithDefaultApp?(path: string, force?: boolean): Promise<void> };

/** Called exclusively from the explicit Open button. Resolve a TFile before
 * opening: a missing destination must never create a new note. */
export async function openTarget(app: SystemApp, path: string, token: Token, win: Window) {
  let dest = token.target?.trim() || '';
  if (/^www\./i.test(dest)) dest = 'https://' + dest;
  if (/^[^\s@:/]+@[^\s@:/]+\.[^\s@:/]+$/.test(dest)) dest = 'mailto:' + dest;
  if (/^(https?:\/\/|mailto:|obsidian:\/\/open\?)/i.test(dest)) {
    win.open(dest, '_blank', 'noopener,noreferrer');
    return;
  }
  if (scheme.test(dest) && !drive.test(dest) && !/^file:/i.test(dest))
    throw Error('不支持直接打开这种地址。');
  const local = resolveLocal(app, path, token);
  if (local?.file) {
    const { file, subpath } = local;
    if (office.test(file.path) && app.openWithDefaultApp) return app.openWithDefaultApp(file.path, true);
    return app.workspace.getLeaf(false).openFile(file, subpath ? { eState: { subpath } } : {});
  }
  const absolute = local?.absolute;
  if (!absolute) throw Error('找不到对应的笔记或附件。');
  if (!systemDocument.test(absolute)) throw Error('无法直接打开这种库外文件。');
  const desktop = win as Window & { require?: (name: string) => { shell?: Shell } };
  const shell = desktop.require?.('electron')?.shell;
  if (!shell?.openPath) throw Error('当前设备无法打开库外路径，请将文件放入笔记库。');
  const error = await shell.openPath(absolute);
  if (error) throw Error('文件不存在或没有可用的打开方式。');
}
