import { type Range, type EditorState, type Transaction } from '@codemirror/state';
import { Decoration, WidgetType, type EditorView } from '@codemirror/view';
import { type App, editorInfoField, Notice, Platform, setIcon } from 'obsidian';
import type { Snapshot } from './display';
import { type Span, type Edit, names } from './model';
import { bodyText, tableData, update } from './edits';
import { Popup } from './popup';
import type { Branch } from './section-model';
import type { SectionUI } from './section-ui';
import { direct, sectionsChanged, type Mode, type Panel, type SectionStore } from './section-state';
import { visibleText, fieldChange } from './section-text';
import { drawTabs, drawTimeline } from './section-controls';
import { drawMind } from './mind-view';
import { drawColumns, syncColumnWidths, type ColumnUI } from './column-view';
import { columnWidthsChanged, historyTools, recordLayout, showColumnMenu, type ColumnRequest } from './column-actions';
import { sectionIndex } from './section-index';
import { styleField } from './column-text';

const mounted = new WeakMap<HTMLElement, Controls>();

/** Only the active tab's heading and the inactive children are replaced.
 * Its actual body stays in the existing editor, including host widgets. */
export function sectionRanges(
  state: EditorState, app: App, store: SectionStore, path: string, data: Snapshot,
  previous?: Snapshot, transaction?: Transaction,
) {
  const ranges: Range<Decoration>[] = [];
  for (const panel of store.panels(path, data, previous, transaction, Platform.isMobile)) {
    const widget = new SectionWidget(app, store, path, panel, data);
    const replace = (from: number, to: number, w?: WidgetType) => {
      // Cover whole lines, including their boundary decorations. Otherwise
      // the host leaves two synthetic blank rows around each block.
      if (from < to) ranges.push(Decoration.replace({ block: true, widget: w, inclusive: true }).range(from, to));
    };
    if (panel.mode === 'tabs') {
      const kids = direct(panel.title!);
      const active = kids[panel.index];
      replace(kids[0].from, state.doc.lineAt(active.token!.to).to, widget);
      const next = kids[panel.index + 1];
      if (next) replace(next.from, panel.to, new Tail());
    } else replace(panel.from, panel.to, widget);
  }
  return ranges.sort((a, b) => a.from - b.from);
}

/** Same Markdown and block extent, only the grid tracks have changed.
 * The editor reuses the mounted widget as well as the inline decoration set. */
export function resizedSection(range: Range<Decoration>, cuts: number[]) {
  const old = range.value.spec.widget;
  if (!(old instanceof SectionWidget) || !old.panel.columns) return;
  const panel = { ...old.panel, columns: { ...old.panel.columns, cuts } };
  const widget = new SectionWidget(old.app, old.store, old.path, panel, old.data);
  return Decoration.replace({ block: true, widget, inclusive: true }).range(range.from, range.to);
}

class Tail extends WidgetType {
  eq() { return true; }
  get estimatedHeight() { return 0; }
  toDOM(view: EditorView) {
    const el = view.dom.ownerDocument.createElement('div');
    el.className = 'inkline-section-tail';
    el.setAttribute('aria-hidden', 'true');
    return el;
  }
}

class SectionWidget extends WidgetType {
  constructor(
    readonly app: App, readonly store: SectionStore, readonly path: string,
    readonly panel: Panel, readonly data: Snapshot,
  ) { super(); }

  eq(other: SectionWidget) {
    const a = this.panel, b = other.panel;
    if (this.path !== other.path || a.from !== b.from || a.to !== b.to ||
        a.key !== b.key || a.mode !== b.mode || a.index !== b.index || a.separator !== b.separator) return false;
    if (a.columns && (a.columns.extra?.from !== b.columns?.extra?.from ||
        a.columns.cuts.join() !== b.columns?.cuts.join() || this.data !== other.data)) return false;
    return this.data === other.data ||
      this.data.source.slice(a.from, a.to) === other.data.source.slice(b.from, b.to);
  }

  updateDOM(root: HTMLElement) {
    // Saving a timeline field on blur may change offsets while the user has
    // already pressed another tab. Retain the real pressed button until click.
    const ui = mounted.get(root);
    return !!ui && (ui.rebindColumns(this) || ui.rebindTabs(this));
  }

  toDOM(view: EditorView) {
    const root = view.dom.ownerDocument.createElement('div');
    root.className = 'inkline-section inkline-view-' + this.panel.mode;
    root.dataset.sectionStart = String(this.panel.from);
    root.setAttribute('contenteditable', 'false');
    const ui = new Controls(this, view, root);
    mounted.set(root, ui);
    ui.mount();
    return root;
  }
  destroy(root: HTMLElement) {
    mounted.get(root)?.destroy();
    mounted.delete(root);
  }
}

class Controls implements SectionUI, ColumnUI {
  get source() { return this.widget.data.source; }
  get tokens() { return this.widget.data.tokens; }
  get mobile() { return Platform.isMobile; }
  get canTriple() {
    const p = this.panel.columns;
    return !this.mobile && !!p && (p.members.length === 3 || !!p.extra);
  }
  readonly separator = this.widget.panel.separator;
  readonly folded = this.widget.panel.folded;
  readonly page = this.widget.panel.page;
  private get panel() { return this.widget.panel; }
  private readonly children = this.panel.title && !this.panel.columns ? direct(this.panel.title) : [];
  private mountedDoc = this.view.state.doc;
  readonly canTab = this.children.length > 0;
  private readonly doc = this.root.ownerDocument;
  private readonly win = this.doc.defaultView!;
  private readonly drafts = new Map<HTMLElement, Span>();
  private readonly abort = new this.win.AbortController();
  private dispose?: () => void;
  private dialog?: Popup;
  private closed = false;
  private composing = false;

  constructor(public widget: SectionWidget, readonly view: EditorView, readonly root: HTMLElement) {}

  rebindColumns(next: SectionWidget) {
    const a = this.panel, b = next.panel;
    if (this.closed || !a.columns || !b.columns || a.key !== b.key || a.from !== b.from ||
        a.to !== b.to || a.columns.members.length !== b.columns.members.length ||
        this.widget.path !== next.path || !!a.columns.extra !== !!b.columns.extra ||
        (this.widget.data !== next.data &&
          this.source.slice(a.from, a.to) !== next.data.source.slice(b.from, b.to))) return false;
    this.widget = next;
    this.mountedDoc = this.view.state.doc;
    if (a.columns.cuts.join() !== b.columns.cuts.join()) syncColumnWidths(this.root, b.columns.cuts);
    return true;
  }

  rebindTabs(next: SectionWidget) {
    const a = this.panel, b = next.panel;
    if (this.closed || this.drafts.size || a.mode !== 'tabs' || b.mode !== 'tabs' ||
        this.widget.path !== next.path || a.key !== b.key || a.index !== b.index || a.from !== b.from) return false;
    const children = direct(b.title!), before = direct(a.title!);
    // The selected title is the only editable label. The other buttons
    // select by index, so later headings can safely move as the body grows.
    if (children.length !== this.children.length || this.children[b.index].start !== children[b.index].start ||
        children.some((n, i) => {
          const old = before[i];
          return old.level !== n.level || this.source.slice(old.start, old.end) !== next.data.source.slice(n.start, n.end);
        })) return false;
    this.widget = next;
    return true;
  }

  mount() {
    // CodeMirror owns the note's selection; the widget owns its fields.
    // Never let input, composition or a paste run through both editors.
    for (const event of ['beforeinput', 'input', 'keydown', 'keyup', 'keypress', 'paste', 'cut', 'copy',
      'compositionstart', 'compositionupdate', 'compositionend']) {
      this.root.addEventListener(event, e => e.stopPropagation());
    }
    this.root.addEventListener('compositionstart', () => { this.composing = true; });
    this.root.addEventListener('compositionend', () => { this.composing = false; });
    this.root.addEventListener('focusout', e => {
      if (this.root.contains(e.relatedTarget as Node | null) || this.dialog) return;
      this.save();
    });
    this.doc.addEventListener('visibilitychange', () => {
      if (this.doc.hidden) this.save();
    }, { signal: this.abort.signal });
    const p = this.panel;
    if (p.columns) this.dispose = drawColumns(this.root, p.columns, this);
    else if (p.mode === 'tabs') this.dispose = drawTabs(this.root, p.title!, this.children[p.index], this) || undefined;
    else if (p.mode === 'time') drawTimeline(this.root, p.run!, this);
    else this.dispose = drawMind(this.root, p.title!, this);
  }

  destroy() {
    this.closed = true;
    this.abort.abort();
    this.dialog?.close();
    this.dispose?.();
  }

  measure() { if (!this.closed) this.view.requestMeasure(); }

  separatorFor(node: Branch) {
    return this.panel.separators?.get(node.from) ?? this.separator;
  }

  private valid() {
    const { state } = this.view;
    const path = state.field(editorInfoField, false)?.file?.path || '';
    if (this.closed || !this.root.isConnected || state.readOnly || path !== this.widget.path) return false;
    const { from, to } = this.panel;
    return state.doc === this.mountedDoc || state.doc.sliceString(from, to) === this.source.slice(from, to);
  }

  popup(anchor?: HTMLElement) {
    this.dialog?.close();
    return this.dialog = new Popup(this.doc, () =>
      anchor?.getBoundingClientRect() ?? this.root.querySelector('.inkline-split')?.getBoundingClientRect() ??
        this.root.getBoundingClientRect(),
      () => {
        this.dialog = undefined;
        if (this.panel.columns && this.drafts.size) this.win.queueMicrotask(() => {
          // A dismissed menu can have taken focus away from the last field.
          // Allow its synchronous action to merge those edits before saving.
          if (!this.closed && !this.dialog && !this.root.contains(this.doc.activeElement)) this.save();
        });
      });
  }

  headingMenu(button: HTMLElement, node: Branch) {
    if (!this.valid()) return;
    const { data } = this.widget;
    const item = sectionIndex(data).from.get(node.from);
    if (!item) return;
    const popup = this.popup(button);
    showColumnMenu(popup, data, item, this.mobile, request => this.setColumns(request), this.panel.columns,
      this.drafts.size ? [] : historyTools(this.view, this.widget.store, this.widget.path, popup));
  }

  layout(index: number, count: 1 | 2 | 3, cuts?: number[]) {
    const plan = this.panel.columns;
    if (!plan || (count === 3 && !this.canTriple)) return;
    if (count === 1) return this.setColumns(null);
    const first = count === 3 && plan.extra && plan.extra.from < plan.members[0].from
      ? plan.extra : plan.members[index];
    const start = first && sectionIndex(this.widget.data).from.get(first.from);
    if (start) this.setColumns({ start, count, cuts });
  }

  private setColumns(request: ColumnRequest | null) {
    if (this.composing || !this.valid()) return;
    this.dialog?.close();
    const { view, panel, widget: { store, path, data } } = this;
    const change = () => {
      if (request) return store.chooseColumns(path, data, request.start, request.count, request.cuts);
      store.choose(path, panel, 'plain');
      return true;
    };
    if (this.drafts.size) {
      this.apply([], undefined, 0, undefined, this.separator, change);
      return;
    }
    if (!recordLayout(view, store, path, change)) return;
    if (request?.cuts && request.count === panel.columns?.members.length && request.start.from === panel.from) {
      view.dispatch({ effects: columnWidthsChanged.of({ from: panel.from, cuts: request.cuts }) });
    } else {
      view.dispatch({ effects: sectionsChanged.of(null), selection: { anchor: request?.start.from ?? panel.from },
        userEvent: 'select.inkline' });
    }
  }

  label(span: Span) {
    return visibleText(this.source, this.widget.data.tokens, span).label;
  }

  field(span: Span, label: string) {
    const el = this.doc.createElement('span');
    el.className = 'inkline-field-text';
    el.contentEditable = 'plaintext-only';
    el.setAttribute('aria-label', '编辑' + label);
    el.setAttribute('role', 'textbox');
    el.dataset.hint = label;
    el.spellcheck = false;
    const value = this.panel.columns ? styleField(el, this.source, this.tokens, span) : this.label(span);
    if (!this.panel.columns) el.textContent = value;
    const dirty = () => {
      if (el.textContent === value) this.drafts.delete(el);
      else this.drafts.set(el, span);
    };
    el.oninput = dirty;
    el.addEventListener('beforeinput', e => {
      if (e.isComposing || this.composing || !e.cancelable) return;
      if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') {
        e.preventDefault();
        dirty();
        el.blur();
        this.save();
      }
    });
    el.onkeydown = e => {
      if (e.isComposing || e.keyCode === 229 || this.composing) return;
      // Chromium's default Select All can escape through the enclosing
      // contenteditable and replace the entire note on the next keystroke.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        this.edit(el, true);
        return;
      }
      if (e.key === 'Escape' || e.key === 'Enter' || ((e.metaKey || e.ctrlKey) && e.key === 's')) {
        e.preventDefault();
        if (e.key === 'Escape') {
          if (this.panel.columns) styleField(el, this.source, this.tokens, span);
          else el.textContent = value;
        }
        dirty();
        el.blur();
        // A background pop-out can change activeElement without dispatching
        // focusout. An explicit confirmation must still reach CodeMirror.
        this.save();
      }
    };
    el.addEventListener('blur', dirty);
    return el;
  }

  edit(field: HTMLElement, select = false) {
    field.focus({ preventScroll: true });
    if (!select) return;
    const range = this.doc.createRange();
    range.selectNodeContents(field);
    const sel = this.win.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }

  check(node: Branch, round = false) {
    const b = this.doc.createElement('button');
    const done = /^[xX]$/.test(node.token?.mark ?? '');
    b.type = 'button';
    b.className = 'inkline-node-check' + (round ? ' inkline-round' : '');
    b.setAttribute('aria-pressed', String(done));
    b.setAttribute('aria-label', (done ? '取消完成 ' : '完成任务 ') + this.source.slice(node.start, node.end));
    const icon = this.doc.createElement('span');
    if (done) setIcon(icon, 'check');
    b.append(icon);
    b.onclick = e => {
      e.stopPropagation();
      if (node.token) this.apply(update(this.source, this.widget.data.tokens, node.token, 'toggle'));
    };
    return b;
  }

  image(node: Branch) {
    let src = node.token?.target;
    if (!src) return null;
    if (!/^https?:\/\//i.test(src)) {
      const name = src.split('#')[0];
      let path = name;
      try { path = decodeURIComponent(name); } catch { /* Keep a literal % in local names. */ }
      const { app } = this.widget;
      const file = app.metadataCache.getFirstLinkpathDest(path, this.widget.path);
      if (!file || !/^(avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(file.extension)) return null;
      src = app.vault.getResourcePath(file);
    }
    const img = this.doc.createElement('img');
    img.alt = this.source.slice(node.start, node.end);
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.draggable = false;
    img.onload = () => this.measure();
    img.onerror = () => { img.hidden = true; this.measure(); };
    img.src = src;
    return img;
  }

  block(node: Branch) {
    const el = this.doc.createElement('button');
    el.type = 'button';
    el.className = 'inkline-open-block';
    const token = node.token;
    const kind = token ? names[token.kind] : '区块';
    // Keep executable fences inert, but use the same syntax-highlighted
    // editor as the normal note. Never expose a raw fence as its label.
    if (token?.kind === 'fence') {
      el.textContent = kind + ' · ' + (token.lang || '纯文本');
      el.onclick = () => this.popup(el).form('编辑代码块', [
        { key: 'lang', label: '语言', value: token.lang ?? '' },
        { key: 'text', label: '代码', type: 'textarea', value: bodyText(this.source, token) },
      ], v => { this.apply(update(this.source, this.widget.data.tokens, token, 'edit', v)); }, { code: true });
      return el;
    }
    let summary = '';
    if (token?.kind === 'table') {
      try { summary = tableData(this.source, token)[0].join(' · '); } catch { /* Use the original editor. */ }
    } else if (token?.kind === 'quote' || token?.kind === 'callout') {
      summary = token.title || this.source.slice(token.start, token.end).split('\n')[0];
    } else if (token?.kind === 'embed') summary = token.target || '';
    el.textContent = kind + ' · ' + (summary.trim().slice(0, 48) || '编辑原文');
    el.title = '在原文中编辑' + kind;
    el.onclick = () => this.apply([], 'plain', 0, node.from);
    return el;
  }

  private save() {
    if (this.drafts.size && !this.closed && !this.composing) this.apply([]);
  }

  /** A field edit, a checkbox toggle or inserting a child produces a single
   * undoable change set. Keep a whole gesture on one immutable snapshot. */
  private apply(extra: Edit[], mode?: Mode | 'plain', index = 0, go?: number, separator = this.separator,
    configure?: () => boolean) {
    if (!this.valid()) return false;
    const { panel, widget, view } = this;
    const edits: Edit[] = [];
    try {
      for (const [el, span] of this.drafts) {
        const text = el.textContent ?? '';
        const t = !panel.columns && widget.data.tokens.find(t => t.start === span.from && t.end === span.to &&
          (t.kind === 'image' || t.kind === 'embed'));
        if (t) edits.push(...update(this.source, widget.data.tokens, t, 'edit', { text }));
        else edits.push(...fieldChange(this.source, widget.data.tokens, span, text));
      }
      edits.push(...extra);
      edits.sort((a, b) => a.from - b.from || a.to - b.to);
      const changes = view.state.changes(edits);
      if (configure && !configure()) throw Error('标题范围已变化，请重新选择。');
      if (mode) widget.store.choose(widget.path, panel, mode, index, separator);
      this.drafts.clear();
      const anchor = go ?? panel.from;
      view.dispatch({
        changes,
        selection: { anchor: changes.mapPos(anchor, -1) },
        effects: sectionsChanged.of(null),
        userEvent: edits.length ? 'input.inkline' : 'select.inkline',
        scrollIntoView: go !== undefined,
      });
      if (go !== undefined) view.focus();
      return true;
    } catch (e) {
      new Notice(e instanceof Error ? e.message : '请重新选择该节点。');
      for (const [el, span] of this.drafts) {
        if (this.panel.columns) styleField(el, this.source, this.tokens, span);
        else el.textContent = this.label(span);
      }
      this.drafts.clear();
      return false;
    }
  }

  mode(mode: 'plain' | 'tabs' | 'map') {
    this.apply([], mode, this.panel.index);
  }
  select(tab: Branch) {
    this.apply([], 'tabs', this.children.indexOf(tab));
  }
  configure(separator: string) {
    this.apply([], 'time', 0, undefined, separator);
  }
  private nextField(tab: boolean) {
    // Dispatch is synchronous, but the host may still be measuring the block.
    this.win.queueMicrotask(() => {
      const root = this.view.contentDOM.querySelector<HTMLElement>(
        '.inkline-section[data-section-start="' + this.panel.from + '"]');
      if (tab) root?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.click();
      else {
        const labels = root?.querySelectorAll<HTMLElement>('.inkline-time-label');
        if (labels?.length) this.edit(labels[labels.length - 1], true);
      }
    });
  }
  addTab() {
    const { to } = this.panel;
    const level = Math.min(...this.children.map(c => c.level!));
    const insert = '\n\n' + '#'.repeat(level) + ' 新子标题\n\n';
    if (this.apply([{ from: to, to, insert }], 'tabs', this.children.length)) this.nextField(true);
  }
  addTask() {
    const { to, run } = this.panel;
    this.page.limit = Math.max(this.page.limit, run!.items.length + 1);
    const last = run!.items[run!.items.length - 1].token!;
    const before = this.source.slice(run!.items[run!.items.length - 1].from, last.from);
    const mark = this.source.slice(last.from, last.start).match(/^(\d+)([.)])|^[-*+]/);
    const bullet = mark?.[1] ? String(Number(mark[1]) + 1) + mark[2] : mark?.[0] ?? '-';
    const insert = '\n' + before + bullet + ' [ ] 时间' + this.separator + '新任务';
    if (this.apply([{ from: to, to, insert }])) this.nextField(false);
  }
}
