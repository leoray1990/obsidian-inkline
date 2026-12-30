import type { App, TFile } from 'obsidian';

const address = /^(?:[a-z][a-z\d+.-]*:\/\/|mailto:|tel:)/i;
const host = /^(?:localhost(?=:\d+)|(?:\d{1,3}\.){3}\d{1,3}|(?:[\p{L}\d-]+\.)+(?:[a-z]{2,63}|xn--[a-z\d-]+|[\p{Script=Han}]{2,}))(?::\d+)?(?:[/?#]|$)/iu;
const attachment = /\.(?:md|canvas|base|pdf|png|jpe?g|webp|avif|gif|bmp|svg|mp[34]|mov|wav|zip|txt|rtf|docx?|xlsx?|pptx?|csv|tsv|odt|ods|odp|key|numbers|pages|epub)(?:#|$)/i;

/** Only an explicit URL is unambiguous. A vault note can itself be called
 * "Node.js", so an exact vault path wins over a bare domain name. */
export function linkTarget(input: string, exists: (path: string) => boolean) {
  const value = input.trim();
  const wrapped = /^\[\[([^\[\]|\r\n]+)(?:\|([^\[\]|\r\n]+))?\]\]$/.exec(value);
  if (wrapped) return { wiki: true, target: wrapped[1].trim(), alias: wrapped[2] };
  if (address.test(value)) return { wiki: false, target: value };
  if (/^(?:file:\/|[a-z]:[\\/]|\/(?!\/))/i.test(value)) return { wiki: false, target: value };
  if (value.startsWith('//')) return { wiki: false, target: 'https:' + value };
  if (/^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/.test(value)) return { wiki: false, target: 'mailto:' + value };
  if (host.test(value) && !attachment.test(value.split('/')[0]) && !exists(value.split('#')[0]))
    return { wiki: false, target: 'https://' + value };
  return { wiki: true, target: value };
}

type Note = Pick<TFile, 'path' | 'basename'>;

/** Search filenames and folders, never note bodies. Keep only the best five
 * rows instead of sorting every matching file after each keystroke. */
export function suggestions<T extends Note>(files: T[], input: string) {
  const query = input.trim().replace(/^\[\[/, '').split(/[#|\]]/, 1)[0].trim().replace(/\.md$/i, '').toLowerCase();
  const rows: { file: T; score: number }[] = [];
  if (!query) return rows;
  for (const file of files) {
    const name = file.basename.toLowerCase();
    const path = file.path.slice(0, -3).toLowerCase();
    const score = name === query || path === query ? 0 : name.startsWith(query) ? 1 :
      name.includes(query) ? 2 : path.includes(query) ? 3 : -1;
    if (score < 0) continue;
    const at = rows.findIndex(r => score < r.score ||
      (score === r.score && (name.length < r.file.basename.length ||
        (name.length === r.file.basename.length && file.path < r.file.path))));
    if (at < 0 && rows.length === 5) continue;
    rows.splice(at < 0 ? rows.length : at, 0, { file, score });
    if (rows.length > 5) rows.pop();
  }
  return rows;
}

let sequence = 0;

/** This picker and its lazy file list live for one open link form only.
 * Resolving the final path is delegated to Obsidian so duplicate names,
 * relative paths, renames and subpaths work in split panes too. */
export class NotePicker {
  private chosen?: { file: TFile; value: string; suffix: string };

  constructor(private readonly app: App, private readonly path: string) {}

  private resolve(value: string) {
    return linkTarget(value, path => !!this.app.metadataCache.getFirstLinkpathDest(path, this.path));
  }

  private pathFor(file: TFile) {
    const cache = this.app.metadataCache;
    const name = cache.fileToLinktext(file, this.path, true);
    return name && cache.getFirstLinkpathDest(name, this.path)?.path === file.path
      ? name : file.path.replace(/\.md$/i, '');
  }

  values(value: string, text: string) {
    if (this.chosen && this.chosen.value === value) {
      const { file, suffix } = this.chosen;
      if (this.app.vault.getAbstractFileByPath(file.path) !== file)
        throw Error('笔记已移除，请重新选择。');
      return { text: text || file.basename, target: this.pathFor(file) + suffix, wiki: '1' };
    }
    const dest = this.resolve(value);
    return { text: text || dest.alias || (dest.wiki ? dest.target : value.trim()),
      target: dest.target, wiki: dest.wiki ? '1' : '' };
  }

  mount(body: HTMLElement, editingWiki = false) {
    const doc = body.ownerDocument;
    const field = body.querySelector<HTMLTextAreaElement>('textarea[name=target]')!;
    const label = body.querySelector<HTMLTextAreaElement>('textarea[name=text]')!;
    const badge = doc.createElement('span');
    badge.className = 'inkline-target-kind';
    badge.setAttribute('aria-live', 'polite');
    field.before(badge);
    const list = doc.createElement('div');
    list.className = 'inkline-notes';
    list.id = 'inkline-notes-' + ++sequence;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', '库内笔记');
    list.hidden = true;
    field.parentElement!.after(list);
    body.classList.add('inkline-link-fields');
    field.setAttribute('aria-autocomplete', 'list');
    field.setAttribute('aria-controls', list.id);
    field.setAttribute('aria-expanded', 'false');
    let files: TFile[] | undefined;
    let active = -1;
    let composing = false;
    const close = () => {
      list.hidden = true;
      field.setAttribute('aria-expanded', 'false');
      field.removeAttribute('aria-activedescendant');
      active = -1;
    };
    const pick = (file: TFile) => {
      const raw = field.value.trim();
      const suffix = raw.match(/#[^\]|\r\n]*/)?.[0] ?? '';
      field.value = this.pathFor(file) + suffix;
      this.chosen = { file, value: field.value, suffix };
      close();
      badge.textContent = '双链';
      // Notify the form without repopulating suggestions for our own pick.
      field.dispatchEvent(new doc.defaultView!.Event('input', { bubbles: true }));
      field.focus({ preventScroll: true });
    };
    const show = () => {
      if (composing || this.chosen) return;
      close();
      const raw = field.value.trim();
      const wiki = editingWiki || this.resolve(raw).wiki;
      badge.textContent = !raw ? '' : wiki ? '双链' : '外链';
      if (!wiki || /[\r\n]/.test(raw)) return;
      const query = raw || (!editingWiki && label.value.trim());
      if (!query) return;
      const matches = suggestions(files ??= this.app.vault.getMarkdownFiles(), query);
      if (!matches.length) return;
      list.replaceChildren();
      for (const { file } of matches) {
        const option = doc.createElement('button');
        option.type = 'button';
        option.tabIndex = -1;
        option.id = list.id + '-' + list.childElementCount;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        const name = doc.createElement('strong');
        name.textContent = file.basename;
        const folder = doc.createElement('span');
        folder.textContent = file.parent?.path || '/';
        option.append(name, folder);
        option.onmousedown = e => e.preventDefault();
        option.onclick = () => pick(file);
        list.append(option);
      }
      list.hidden = false;
      list.scrollTop = 0;
      field.setAttribute('aria-expanded', 'true');
    };
    field.addEventListener('compositionstart', () => { composing = true; close(); });
    field.addEventListener('compositionend', () => { composing = false; show(); });
    field.addEventListener('input', () => {
      if (this.chosen?.value === field.value) return;
      this.chosen = undefined;
      show();
    });
    field.addEventListener('focus', show);
    if (!editingWiki) label.addEventListener('input', () => { if (!field.value) show(); });
    field.addEventListener('keydown', e => {
      if (e.isComposing || composing || e.keyCode === 229) return;
      if (list.hidden && e.key === 'ArrowDown') show();
      if (list.hidden) return;
      const options = Array.from(list.querySelectorAll('button'));
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'Enter' && active !== -1) {
        e.preventDefault();
        options[active].click();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        options[active]?.setAttribute('aria-selected', 'false');
        active = e.key === 'ArrowDown' ? (active + 1) % options.length :
          (active <= 0 ? options.length : active) - 1;
        const next = options[active];
        next.setAttribute('aria-selected', 'true');
        field.setAttribute('aria-activedescendant', next.id);
        next.scrollIntoView({ block: 'nearest' });
      }
    });
    return field;
  }
}
