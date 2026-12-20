import { StateEffect, type EditorState, type Range } from '@codemirror/state';
import { Decoration, type EditorView } from '@codemirror/view';
import type { App } from 'obsidian';
import { orderEdit, type Group } from './layout-model';
import type { Token } from './model';

export type Ratio = 'lead' | 'pair';
type Widths = { lead: number; pair: number };
const defaults: Widths = { lead: 45, pair: 50 };
const storageKey = 'inkline:photo-widths:1';
export const widthsChanged = StateEffect.define<null>();

/** A local lookup key only. Never keep image URLs, captions or paths in storage.
 * Sorting targets makes a swap preserve the space allocated to each position. */
function keyFor(path: string, g: Group) {
  const ids = g.images.map(t => t.target ?? '').sort();
  let a = 2166136261, b = 5381;
  for (const part of [path, ...ids]) {
    a = Math.imul(a ^ part.length, 16777619);
    for (let i = 0; i < part.length; i++) {
      const c = part.charCodeAt(i);
      a = Math.imul(a ^ c, 16777619);
      b = Math.imul(b, 33) ^ c;
    }
  }
  return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
}

export function ratioLimit(kind: Ratio, value: number) {
  return Number.isFinite(value)
    ? Math.max(30, Math.min(kind === 'lead' ? 60 : 70, Math.round(value)))
    : defaults[kind];
}

/** Obsidian scopes local storage to a vault and device. A connected group has
 * no observer and makes no storage calls while typing or dragging. */
export class PhotoWidths {
  private saved = new Map<string, Widths>();
  private keys = new WeakMap<Group, { path: string; key: string }>();

  constructor(private readonly app: App) {
    try {
      const values = app.loadLocalStorage(storageKey);
      if (Array.isArray(values)) for (const row of values.slice(-256)) {
        if (!Array.isArray(row) || typeof row[0] !== 'string' || !/^[a-z0-9]+-[a-z0-9]+$/.test(row[0])) continue;
        this.saved.set(row[0], { lead: ratioLimit('lead', row[1]), pair: ratioLimit('pair', row[2]) });
      }
    } catch {
      // Restricted browser storage should never stop the editor from loading.
    }
  }

  private key(path: string, g: Group) {
    const prior = this.keys.get(g);
    if (prior && prior.path === path) return prior.key;
    const key = keyFor(path, g);
    this.keys.set(g, { path, key });
    return key;
  }

  read(path: string, g: Group): Widths {
    if (!this.saved.size) return defaults;
    return this.saved.get(this.key(path, g)) ?? defaults;
  }

  set(path: string, g: Group, kind: Ratio, value: number) {
    const key = this.key(path, g);
    const next = { ...this.read(path, g), [kind]: ratioLimit(kind, value) };
    this.saved.delete(key);
    this.saved.set(key, next);
    if (this.saved.size > 256) this.saved.delete(this.saved.keys().next().value!);
    if (!path) return;
    try {
      this.app.saveLocalStorage(storageKey, Array.from(this.saved, ([id, w]) => [id, w.lead, w.pair]));
    } catch {
      // Retain the in-memory value for this session.
    }
  }
}

export function paired(g: Group) {
  return g.layout === 'left' || g.layout === 'right';
}

// The same handful of line styles can occur hundreds of times. Only the
// offsets differ between immutable documents, so share the decorations.
const lines = new Map<string, Decoration>();
function lineStyle(cls: string, style: string) {
  const key = cls + style;
  let value = lines.get(key);
  if (!value) {
    const attrs: Record<string, string> = { class: cls };
    if (style) attrs.style = style;
    value = Decoration.line({ attributes: attrs });
    lines.set(key, value);
  }
  return value;
}

/** Give the host's live images a layout, without replacing text or any widgets.
 * Only image-only rows and a paragraph with an edge image receive geometry. */
export function photoLines(
  state: EditorState, marks: Range<Decoration>[], photos: Group[], widths: PhotoWidths, path: string,
) {
  const line = (pos: number, cls: string, style = '') => {
    marks.push(lineStyle(cls, style).range(pos));
  };
  for (const g of photos) {
    const wrap = paired(g);
    if (g.caption) line(g.caption.from - 1, 'inkline-photo-caption');
    if (!wrap && g.layout !== 'row') continue;
    const start = wrap ? 1 : 0;
    const w = widths.read(path, g);
    if (wrap) {
      line(g.from, 'inkline-photo-line inkline-wrap-' + g.layout, '--inkline-lead:' + w.lead + '%');
    }
    // Nested paragraphs may have a wrapping lead followed by stacked images.
    // Each actual source line is independent. Never merge visible line nodes.
    let i = start;
    while (i < g.images.length) {
      const first = g.images[i];
      const end = g.layout === 'row' ? g.to : state.doc.lineAt(first.from).to;
      let j = i + 1;
      while (j < g.images.length && g.images[j].to <= end) j++;
      const count = j - i;
      if (count > 1) {
        line(first.from, 'inkline-photo-line inkline-gallery' + (count === 2 ? ' inkline-pair' : ''),
          '--inkline-pair:' + w.pair + '%;--inkline-count:' + Math.min(count, 4));
      }
      i = j;
    }
  }
}

/** Resolve native embeds by their document offsets only on explicit interaction.
 * Positional lookup distinguishes repeated pictures and handles virtualized rows. */
export function pictureNodes(view: EditorView, images: Token[]) {
  const nodes = new Map<number, HTMLElement>();
  const needed = new Set(images.map(t => t.from));
  for (const node of Array.from(view.contentDOM.querySelectorAll<HTMLElement>(
    '.cm-line > .image-embed,.cm-line > .internal-embed,.cm-line > .external-embed',
  ))) {
    if (node.closest('.cm-editor') !== view.dom) continue;
    try {
      const offset = view.posAtDOM(node);
      if (needed.has(offset)) nodes.set(offset, node);
    } catch {
      // A pending host render may temporarily have no document position.
    }
  }
  return images.map(t => nodes.get(t.from));
}

/** Native desktop drags still work across notes, into text and outside the
 * editor. Claim only an image dropped directly onto a peer in the same group.
 * No dataTransfer payload is read or written. */
export function photoDrag(view: EditorView, event: DragEvent, source: string, photos: Group[]) {
  const origin = (event.target as Element)?.closest?.<HTMLElement>('.image-embed');
  if (!origin || origin.closest('.cm-editor') !== view.dom) return;
  const offset = view.posAtDOM(origin);
  const group = photos.find(g => g.images.length > 1 && g.images.some(t => t.from === offset));
  if (!group) return;
  const doc = view.state.doc;
  const nodes = pictureNodes(view, group.images);
  const start = nodes.indexOf(origin);
  if (start < 0) return;
  let highlighted: HTMLElement | undefined;
  function clear() {
    highlighted?.classList.remove('inkline-destination');
    highlighted = undefined;
  }
  function over(e: DragEvent) {
    const node = (e.target as Element)?.closest?.<HTMLElement>('.image-embed');
    if (!node || node !== highlighted) clear();
    if (view.state.doc !== doc || !node || node === origin || !nodes.includes(node) ||
        e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) {
      clear();
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    highlighted = node;
    node.classList.add('inkline-destination');
    return node;
  }
  return {
    clear, over,
    drop(e: DragEvent) {
      const node = over(e);
      if (!node) return;
      clear();
      const target = nodes.indexOf(node);
      const indices = nodes.map((_, i) => i);
      [indices[start], indices[target]] = [indices[target], indices[start]];
      const edits = orderEdit(source, group, indices);
      if (edits.length) view.dispatch({ changes: edits, userEvent: 'input.drop.inkline' });
    },
  };
}
