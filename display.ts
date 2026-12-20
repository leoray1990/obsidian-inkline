import { EditorState, Prec, Range, StateField, Text, type Transaction } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import {
  App,
  Component,
  editorInfoField,
  editorLivePreviewField,
  finishRenderMath,
  MarkdownRenderer,
  renderMath,
  setIcon,
} from 'obsidian';
import { names, looks, Kind, Span, Token } from './model';
import { parseDocument, type ParsedDocument } from './parser';
import { groups, type Group } from './layout-model';
import { photoLines, PhotoWidths, widthsChanged } from './layout-view';
import { sectionsChanged, type SectionStore } from './section-state';
import { resizedSection, sectionRanges } from './section-widget';
import { columnWidthsChanged } from './column-actions';
import { headingGrips } from './column-entry';

export type Snapshot = ParsedDocument & { source: string; photos: Group[] };
const cache = new WeakMap<Text, Snapshot>();
/** One parse per immutable document. Cursor moves, painting and taps re-use it. */
export function read(doc: Text, transaction?: Transaction): Snapshot {
  let result = cache.get(doc);
  if (!result) {
    const source = doc.toString();
    const prior = transaction?.docChanged ? cache.get(transaction.startState.doc) : undefined;
    const parsed = parseDocument(source, prior, transaction?.changes);
    // Share discovery across render, pointer hit-testing, and editing. Plain
    // notes pay no grouping cost and never create any image controls.
    const photos = source.includes('![') ? groups(source, parsed.tokens) : [];
    result = { source, ...parsed, photos };
    cache.set(doc, result);
  }
  return result;
}
export function live(state: EditorState) {
  return state.field(editorLivePreviewField, false) === true;
}
export const colors = [
  ['默认', '', 'var(--text-highlight-bg)'],
  ['红', '🔴', '#f66576'],
  ['橙', '🟠', '#ff994d'],
  ['黄', '🟡', '#f4d34c'],
  ['绿', '🟢', '#53c889'],
  ['蓝', '🔵', '#5dacf5'],
  ['紫', '🟣', '#b192ff'],
] as const;

class Hint extends WidgetType {
  constructor(
    readonly token: Token,
    readonly label: string,
    readonly icon = '',
  ) {
    super();
  }
  eq(w: Hint) {
    return (
      w.token.from === this.token.from &&
      w.token.kind === this.token.kind &&
      w.label === this.label &&
      w.icon === this.icon
    );
  }
  toDOM(view: EditorView) {
    const el = view.dom.ownerDocument.createElement('span');
    el.className = 'inkline-hint inkline-' + this.token.kind;
    el.dataset.ink = String(this.token.from);
    el.setAttribute('aria-label', names[this.token.kind] + ' ' + this.label);
    if (this.icon) setIcon(el, this.icon);
    if (this.label) el.appendText(this.label);
    return el;
  }
}

/** Obsidian normally owns rich content. Only use a replacement if the caret
 * would expose its source. Never render executable plugin fences ourselves. */
class Rendered extends WidgetType {
  component?: Component;
  constructor(
    readonly app: App,
    readonly token: Token,
    readonly raw: string,
    readonly path: string,
    readonly block: boolean,
  ) {
    super();
  }
  eq(w: Rendered) {
    return (
      this.raw === w.raw && this.token.from === w.token.from && this.path === w.path && this.block === w.block
    );
  }
  toDOM(view: EditorView) {
    const t = this.token;
    const el = view.dom.ownerDocument.createElement(this.block ? 'div' : 'span');
    el.dataset.ink = String(t.from);
    el.className = 'inkline-rendered ' + (this.block ? 'inkline-block ' : '') + 'inkline-' + t.kind;
    const fallback = () => {
      el.textContent = t.title || t.target || names[t.kind];
    };
    if (t.kind === 'math' || t.kind === 'mathBlock') {
      try {
        el.appendChild(renderMath(this.raw.slice(t.start - t.from, t.end - t.from), t.kind === 'mathBlock'));
        void finishRenderMath().catch(fallback);
      } catch {
        fallback();
      }
    } else {
      this.component = new Component();
      this.component.load();
      void MarkdownRenderer.render(this.app, this.raw, el, this.path, this.component).then(() => {
        if (!this.component) return;
        if (!el.hasChildNodes()) fallback();
        view.requestMeasure();
      }, fallback);
    }
    return el;
  }
  destroy() {
    this.component?.unload();
    this.component = undefined;
  }
}
// A host widget contains a live editor and drag targets. Even a visually
// identical MarkdownRenderer copy would discard that state on cursor changes.
const rendered: Kind[] = ['math', 'mathBlock', 'callout'];
const standalone: Kind[] = ['foot', 'footInline', 'comment', 'blockId', 'rule'];
export const linkKinds: Kind[] = ['link', 'wiki', 'url'];
export const lockedKinds: Kind[] = [...rendered, ...standalone, ...linkKinds, 'html', 'tag'];
function active(token: Token, state: EditorState) {
  return state.selection.ranges.some((r) => r.head >= token.from && r.head <= token.to);
}
function withinLine(state: EditorState, t: Token) {
  return state.doc.lineAt(t.from).from === t.from && state.doc.lineAt(t.to).to === t.to;
}
type Layer = { marks: DecorationSet; atomic: DecorationSet; watch: Token[]; key: string; panels: Range<Decoration>[]; path: string };
function focusKey(state: EditorState, watch: Token[]) {
  return watch
    .filter((t) => active(t, state))
    .map((t) => t.from)
    .join(',');
}

function buildLayer(state: EditorState, app: App, widths: PhotoWidths, sections: SectionStore, transaction?: Transaction): Layer {
  const marks: Range<Decoration>[] = [],
    atomic: Range<Decoration>[] = [],
    watch: Token[] = [];
  const path = state.field(editorInfoField, false)?.file?.path || '';
  const data = read(state.doc, transaction);
  const { source, tokens, photos } = data;
  const previous = transaction?.docChanged ? cache.get(transaction.startState.doc) : undefined;
  const panels = sectionRanges(state, app, sections, path, data, previous, transaction);
  if (photos.length) photoLines(state, marks, photos.filter(g =>
    !panels.some(r => g.from < r.to && g.to > r.from)), widths, path);
  marks.push(...panels);
  atomic.push(...panels);
  const grip = !state.readOnly && state.facet(EditorView.editable) ? headingGrips(marks) : null;
  const cover = (s: Span, widget?: WidgetType, block = false) => {
    if (s.to <= s.from) return;
    const range = Decoration.replace({ widget, block, inclusive: false }).range(s.from, s.to);
    marks.push(range);
    atomic.push(range);
  };
  let consumed = -1;
  let index = 0;
  for (const t of tokens) {
    if (t.from < consumed || t.to > source.length || t.from >= t.to) continue;
    // Do not mount hidden link, table, image or executable block renderers.
    while (index < panels.length && panels[index].to <= t.from) index++;
    if (index < panels.length && t.to > panels[index].from) continue;
    const kind = t.kind;
    if (kind === 'heading') grip?.(t);
    if (kind === 'frontmatter' || kind === 'list' || kind === 'task') continue;
    if (kind === 'table' || kind === 'image' || kind === 'embed') {
      // The table owns the whole range, including its nested cells. Obsidian
      // also owns image resize handles and the dragged file reference.
      consumed = t.to;
      continue;
    }
    if (rendered.includes(kind)) {
      watch.push(t);
      if (active(t, state)) {
        const block = withinLine(state, t) && kind !== 'math';
        cover(t, new Rendered(app, t, source.slice(t.from, t.to), path, block), block);
        consumed = t.to;
      }
      continue;
    }
    if (standalone.includes(kind)) {
      const w =
        kind === 'rule'
          ? new Hint(t, '')
          : kind === 'blockId'
            ? new Hint(t, '', 'link-2')
            : kind === 'comment'
              ? new Hint(t, '', 'message-square')
              : new Hint(t, t.target || '注');
      cover(t, w);
      consumed = t.to;
      continue;
    }
    if (kind === 'fence') {
      // Leave the editable code and all internal newlines in CodeMirror.
      // Suppress just the structural fence text, never its contents.
      if (t.mark && /^[~\x60]{3,}/.test(t.mark)) {
        const first = state.doc.lineAt(t.from),
          last = state.doc.lineAt(t.to - 1);
        if (first.number !== last.number) {
          cover({ from: t.from, to: first.to }, new Hint(t, t.lang || '纯文本', 'code-xml'));
          cover({ from: last.from, to: t.to });
        }
      } else for (const h of t.hide) cover(h);
      continue;
    }
    if (kind === 'html') {
      // Keep inline content editable without executing HTML. Block HTML is
      // left to Obsidian until it would expand into literal markup.
      const raw = source.slice(t.from, t.to);
      if (withinLine(state, t)) {
        watch.push(t);
        if (active(t, state)) cover(t, new Hint(t, 'HTML', 'code-xml'));
      } else if (/^<\//.test(raw)) cover(t);
      else cover(t, new Hint(t, '', 'code-xml'));
      continue;
    }
    if (kind === 'link' && t.start === t.end) {
      cover(t, new Hint(t, t.target || '链接', 'link'));
      consumed = t.to;
      continue;
    }
    if (kind === 'quote') {
      for (const h of t.hide) cover(h, new Hint(t, ''));
      continue;
    }
    for (const h of t.hide) cover(h);
    if (t.end <= t.start) continue;
    if (looks.includes(kind) || linkKinds.includes(kind) || kind === 'tag' || kind === 'footDef') {
      const attrs: Record<string, string> = { 'data-ink': String(t.from) };
      if (kind === 'highlight') {
        const match = colors.find((c) => c[1] === t.color);
        if (match?.[1]) attrs.style = '--inkline-hue:' + match[2];
      }
      marks.push(
        Decoration.mark({ class: 'inkline-span inkline-' + kind, attributes: attrs }).range(t.start, t.end),
      );
    }
  }
  return {
    marks: Decoration.set(marks, true),
    atomic: Decoration.set(atomic, true),
    watch,
    key: focusKey(state, watch),
    panels,
    path,
  };
}
export function display(app: App, isOn: () => boolean, widths: PhotoWidths, sections: SectionStore) {
  const enabled = (s: EditorState) => live(s) && isOn();
  function compute(state: EditorState, transaction?: Transaction) {
    if (!enabled(state)) return null;
    try {
      return buildLayer(state, app, widths, sections, transaction);
    } catch (e) {
      console.error('Inkline: skipped editor decorations', e);
      return null;
    }
  }
  const field = StateField.define<Layer | null>({
    create: compute,
    update(value, tr) {
      if (!enabled(tr.state)) return null;
      if (!value || tr.docChanged || tr.reconfigured ||
          value.path !== (tr.state.field(editorInfoField, false)?.file?.path || '') ||
          tr.effects.some(e => e.is(widthsChanged) || e.is(sectionsChanged)))
        return compute(tr.state, tr);
      if (tr.selection && focusKey(tr.state, value.watch) !== value.key) return compute(tr.state);
      for (const effect of tr.effects) if (effect.is(columnWidthsChanged)) {
        // A divider changes one block decoration. Leave the rest of a long
        // note, its images, and all Markdown and outline caches untouched.
        const { from, cuts } = effect.value;
        const old = value.panels.find(r => r.from === from);
        const next = old && resizedSection(old, cuts);
        if (!old || !next) return compute(tr.state);
        const replace = (set: DecorationSet) => set.update({
          filterFrom: old.from, filterTo: old.to, filter: (_f, _t, d) => d !== old.value, add: [next],
        });
        return { ...value, marks: replace(value.marks), atomic: replace(value.atomic),
          panels: value.panels.map(p => p === old ? next : p) };
      }
      return value;
    },
    provide: (f) => [
      EditorView.decorations.from(f, (v) => v?.marks || Decoration.none),
      EditorView.atomicRanges.of((view) => view.state.field(f, false)?.atomic || Decoration.none),
      EditorView.editorAttributes.from(f, (v) => (v ? { class: 'inkline-on' } : { class: '' })),
    ],
  });
  // An atomic region is one cursor step, not one deletable character.
  // Never let a host Backspace/Delete operation consume inactive children.
  const protect = EditorState.changeFilter.of(tr => {
    if (!tr.docChanged || (!tr.isUserEvent('delete') && !tr.isUserEvent('input')) ||
        tr.isUserEvent('input.inkline')) return true;
    const blocks = tr.startState.field(field, false)?.panels;
    if (!blocks?.length) return true;
    let ok = true;
    tr.changes.iterChangedRanges((from, to) => {
      if (blocks.some(b => from < b.to && to > b.from)) ok = false;
    });
    return ok;
  });
  return Prec.highest([field, protect]);
}
