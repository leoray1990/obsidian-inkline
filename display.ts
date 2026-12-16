import { EditorState, Prec, Range, StateField, Text } from '@codemirror/state';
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
import { parse } from './parser';

export type Snapshot = { source: string; tokens: Token[] };
const cache = new WeakMap<Text, Snapshot>();
/** One parse per immutable document. Cursor moves, painting and taps re-use it. */
export function read(doc: Text): Snapshot {
  let result = cache.get(doc);
  if (!result) {
    const source = doc.toString();
    result = { source, tokens: parse(source) };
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
    readonly action = '',
  ) {
    super();
  }
  eq(w: Hint) {
    return (
      w.token.from === this.token.from &&
      w.token.kind === this.token.kind &&
      w.label === this.label &&
      w.icon === this.icon &&
      w.action === this.action
    );
  }
  toDOM(view: EditorView) {
    const el = view.dom.ownerDocument.createElement('span');
    el.className = 'inkline-hint inkline-' + this.token.kind;
    el.dataset.ink = String(this.token.from);
    if (this.action) el.dataset.inkAction = this.action;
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
const rendered: Kind[] = ['image', 'embed', 'math', 'mathBlock', 'table', 'callout'];
const standalone: Kind[] = ['foot', 'footInline', 'comment', 'blockId', 'rule'];
export const linkKinds: Kind[] = ['link', 'wiki', 'url'];
export const lockedKinds: Kind[] = [...rendered, ...standalone, ...linkKinds, 'html', 'tag'];
function active(token: Token, state: EditorState) {
  return state.selection.ranges.some((r) => r.head >= token.from && r.head <= token.to);
}
function withinLine(state: EditorState, t: Token) {
  return state.doc.lineAt(t.from).from === t.from && state.doc.lineAt(t.to).to === t.to;
}
type Layer = { marks: DecorationSet; atomic: DecorationSet; watch: Token[]; key: string };
function focusKey(state: EditorState, watch: Token[]) {
  return watch
    .filter((t) => active(t, state))
    .map((t) => t.from)
    .join(',');
}

function buildLayer(state: EditorState, app: App): Layer {
  const marks: Range<Decoration>[] = [],
    atomic: Range<Decoration>[] = [],
    watch: Token[] = [];
  const path = state.field(editorInfoField, false)?.file?.path || '';
  const { source, tokens } = read(state.doc);
  const cover = (s: Span, widget?: WidgetType, block = false) => {
    if (s.to <= s.from) return;
    const range = Decoration.replace({ widget, block, inclusive: false }).range(s.from, s.to);
    marks.push(range);
    atomic.push(range);
  };
  let consumed = -1;
  for (const t of tokens) {
    if (t.from < consumed || t.to > source.length || t.from >= t.to) continue;
    const kind = t.kind;
    if (kind === 'frontmatter') continue;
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
    if (kind === 'task' || kind === 'list') {
      if (t.hide.length) {
        const mark = t.mark || '-';
        const widget =
          kind === 'task'
            ? new Hint(t, /[ xX]/.test(mark) ? '' : mark, mark === ' ' ? 'square' : 'square-check', 'tick')
            : new Hint(t, /^\d/.test(mark) ? mark : '•');
        cover(t.hide[0], widget);
        for (const h of t.hide.slice(1)) cover(h);
      }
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
  };
}
export function display(app: App, isOn: () => boolean) {
  const enabled = (s: EditorState) => live(s) && isOn();
  function compute(state: EditorState) {
    if (!enabled(state)) return null;
    try {
      return buildLayer(state, app);
    } catch (e) {
      console.error('Inkline: skipped editor decorations', e);
      return null;
    }
  }
  const field = StateField.define<Layer | null>({
    create: compute,
    update(value, tr) {
      if (!enabled(tr.state)) return null;
      if (!value || tr.docChanged || tr.reconfigured) return compute(tr.state);
      if (tr.selection && focusKey(tr.state, value.watch) !== value.key) return compute(tr.state);
      return value;
    },
    provide: (f) => [
      EditorView.decorations.from(f, (v) => v?.marks || Decoration.none),
      EditorView.atomicRanges.of((view) => view.state.field(f, false)?.atomic || Decoration.none),
      EditorView.editorAttributes.from(f, (v) => (v ? { class: 'inkline-on' } : { class: '' })),
    ],
  });
  return Prec.highest(field);
}
