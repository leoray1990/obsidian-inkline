import { Editor, Notice, Platform, Plugin, editorInfoField } from 'obsidian';
import { EditorSelection, EditorState, Prec, Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin, ViewUpdate, keymap } from '@codemirror/view';
import { Popup } from './popup';
import { actions } from './actions';
import { blocks, Edit, looks, Span, Token } from './model';
import { display, live, lockedKinds, read } from './display';
import { update } from './edits';

type Point = { x: number; y: number };
type Found = {
  pos: number;
  hit: Token[];
  lock: boolean;
  node?: HTMLElement;
  cell?: { row: number; col: number };
  tick: boolean;
};
type Press = Point & { found: Found | null; moving: boolean; touch: boolean };
const richSelector =
  '.cm-embed-block,.internal-embed,.external-embed,.image-embed,.math,.cm-callout,.cm-table-widget,.ggt-lp,.inkline-rendered,.cm-foldPlaceholder,table';
const blockWidget = ['table', 'math', 'mathBlock', 'callout', 'embed', 'image', 'fence', 'html'];
function near(tokens: Token[], pos: number) {
  return tokens
    .filter((t) => t.from <= pos && pos <= t.to && t.kind !== 'frontmatter' && t.kind !== 'escape')
    .sort((a, b) => Number(b.from === pos) - Number(a.from === pos) || a.to - a.from - (b.to - b.from));
}
function cellOf(el: Element) {
  const cell = el.closest<HTMLTableCellElement>('td,th');
  const row = cell?.closest('tr');
  if (!cell || !row) return;
  if (cell.matches('.ggt-cell[data-r][data-c]'))
    return { row: Number(cell.dataset.r), col: Number(cell.dataset.c) };
  return { row: row.rowIndex, col: cell.cellIndex };
}
function bounds(el: HTMLElement, y?: number) {
  const lines = Array.from(el.getClientRects());
  return (y !== undefined && lines.find((l) => l.top <= y && y <= l.bottom)) || lines[0] || null;
}
function pos(view: EditorView, el: HTMLElement) {
  try {
    return view.posAtDOM(el);
  } catch {
    return -1;
  }
}
/** Locate existing Obsidian widgets via CodeMirror positions, not displayed
 * text (a repeated title can have a different target on every line). */
function find(view: EditorView, el: HTMLElement, p: Point): Found | null {
  const marked = el.closest<HTMLElement>('[data-ink]');
  const rich = el.closest<HTMLElement>(richSelector);
  const native = el.closest<HTMLElement>(
    '.cm-link,.cm-hmd-internal-link,.cm-url,.cm-hashtag,.cm-inline-code,.cm-strong,.cm-em,.cm-highlight,.cm-strikethrough,.cm-formatting,.cm-underline,.cm-footref,.task-list-item-checkbox,.siyuan-code-header',
  );
  if (
    !view.contentDOM.contains(el) ||
    el.closest(
      '.metadata-container,.cm-gutters,.collapse-indicator,.callout-fold,video,audio,iframe,.siyuan-code-header,.code-block-flair',
    )
  )
    return null;
  const { tokens } = read(view.state.doc);
  const at = marked ? Number(marked.dataset.ink) : -1;
  const exact = at >= 0 ? tokens.find((t) => t.from === at) : undefined;
  let n = exact?.start ?? -1,
    chosen = exact;
  if (!chosen && rich) {
    const outer = el.closest<HTMLElement>('.cm-table-widget,.ggt-lp,.cm-callout') || rich;
    let start = pos(view, outer);
    if (start < 0 && outer.parentElement) start = pos(view, outer.parentElement);
    chosen = near(tokens, start).find((t) => blockWidget.includes(t.kind));
    if (chosen) n = chosen.start;
  }
  if (!chosen) {
    const raw = view.posAtCoords(p) ?? pos(view, el);
    if (raw < 0) return null;
    n = raw;
    const line = view.state.doc.lineAt(n);
    const hits = near(tokens, n);
    if (native || rich) chosen = hits[0];
    if (!chosen)
      chosen = hits.find(
        (t) =>
          blocks.includes(t.kind) || t.kind === 'html' || t.kind === 'rule' || (t.start <= n && n < t.end),
      );
    if (!chosen) return null;
    if (!native && !rich && n === line.to) {
      const edge = view.coordsAtPos(n);
      if (edge && Math.abs(edge.left - p.x) > 9) return null;
    }
  }
  const owner = chosen;
  n = Math.max(owner.start, Math.min(n, owner.end));
  const hit = near(tokens, n).filter((t) => t === owner || (t.from <= owner.from && t.to >= owner.to));
  if (!hit.includes(owner)) hit.push(owner);
  const node =
    el.closest<HTMLElement>('td,th') ||
    marked ||
    rich ||
    native ||
    el.closest<HTMLElement>('.cm-line') ||
    undefined;
  return {
    pos: n,
    hit,
    node,
    lock:
      !!rich ||
      hit.some((t) => lockedKinds.includes(t.kind)) ||
      !!el.closest('.inkline-hint,.task-list-item-checkbox,.siyuan-code-header'),
    cell: cellOf(el),
    tick: !!el.closest('[data-ink-action="tick"],.task-list-item-checkbox'),
  };
}
function textAnchor(view: EditorView, range: Span) {
  const a = view.coordsAtPos(range.from, 1),
    b = view.coordsAtPos(range.to, -1);
  if (!a && !b) return null;
  const left = a || b!,
    right = b && Math.abs(b.top - left.top) < 4 ? b : left;
  const win = view.dom.ownerDocument.defaultView!;
  return new win.DOMRect(
    Math.min(left.left, right.left),
    left.top,
    Math.max(1, Math.abs(right.right - left.left)),
    left.bottom - left.top,
  );
}
function sourcePath(state: EditorState) {
  return state.field(editorInfoField, false)?.file?.path || '';
}
function isMutable(view: EditorView) {
  return !view.state.readOnly && view.state.facet(EditorView.editable) && live(view.state);
}
function avoidDefault(e: Event) {
  if (e.cancelable) e.preventDefault();
  e.stopImmediatePropagation();
}

class Interaction {
  private popup?: Popup;
  private press?: Press;
  private abort: AbortController;
  private timer = 0;
  private win: Window & typeof globalThis;
  private touched = 0;
  private closed = false;
  constructor(
    readonly view: EditorView,
    readonly owner: Inkline,
  ) {
    this.win = view.dom.ownerDocument.defaultView!;
    this.abort = new this.win.AbortController();
    const signal = this.abort.signal;
    // Capture before CodeMirror reveals syntax or another editor extension
    // follows a link. Leave normal typing, selection and scrolling to CM.
    const listen = (event: string, run: (e: any) => void, passive = false) =>
      view.dom.addEventListener(event, run, { capture: true, signal, passive });
    listen('pointerdown', this.down);
    listen('pointermove', this.move, true);
    listen('pointercancel', () => {
      this.press = undefined;
    });
    listen('pointerup', this.up);
    listen('mousedown', (e: MouseEvent) => {
      if (this.press?.found?.lock && !this.press.moving && e.button === 0) avoidDefault(e);
    });
    listen(
      'touchstart',
      (e: TouchEvent) => {
        if (this.press?.found?.lock) e.stopImmediatePropagation();
      },
      true,
    );
    listen('click', this.click);
    // Virtual keyboards may send beforeinput without a keydown. Never
    // intervene in an ongoing IME composition or non-cancelable mutation.
    listen('beforeinput', (e: InputEvent) => {
      if (!e.cancelable || e.isComposing || e.defaultPrevented) return;
      const dir =
        e.inputType === 'deleteContentBackward' ? -1 : e.inputType === 'deleteContentForward' ? 1 : 0;
      if (dir && protect(this.view, dir, this)) avoidDefault(e);
    });
    listen('compositionstart', () => this.hide());
    listen('contextmenu', () => {
      this.press = undefined;
      this.hide();
    });
    listen('keydown', (e: KeyboardEvent) => {
      if (!['Shift', 'Alt', 'Control', 'Meta'].includes(e.key)) this.hide();
    });
  }
  get ready() {
    return !this.closed && this.owner.on && isMutable(this.view) && !this.view.composing;
  }
  hide() {
    this.popup?.close();
    this.win.clearTimeout(this.timer);
  }
  destroy() {
    this.closed = true;
    this.hide();
    this.abort.abort();
  }
  update(v: ViewUpdate) {
    if (v.docChanged || !this.owner.on || !live(v.state)) {
      this.hide();
      this.press = undefined;
      return;
    }
    if (
      !v.selectionSet ||
      v.state.selection.ranges.length !== 1 ||
      v.state.selection.main.empty ||
      this.press ||
      v.view.composing
    )
      return;
    // Keyboard and native phone selection handles can change the selection
    // without sending mouse events to the content area.
    if (!v.view.hasFocus) return;
    this.win.clearTimeout(this.timer);
    this.timer = this.win.setTimeout(() => {
      if (this.ready && !this.view.state.selection.main.empty) this.present();
    }, 180);
  }
  private down = (e: PointerEvent) => {
    this.hide();
    this.press = undefined;
    if (!this.ready || !e.isPrimary || e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey)
      return;
    const p = { x: e.clientX, y: e.clientY },
      el = e.target as HTMLElement;
    const found = find(this.view, el, p),
      touch = e.pointerType === 'touch' || e.pointerType === 'pen';
    this.press = { ...p, found, moving: false, touch };
    if (found?.lock) {
      if (touch) e.stopImmediatePropagation();
      else avoidDefault(e);
    }
  };
  private move = (e: PointerEvent) => {
    if (this.press && Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) > 7)
      this.press.moving = true;
  };
  private up = (e: PointerEvent) => {
    const press = this.press;
    if (!press || !this.ready) return;
    if (press.moving) {
      this.press = undefined;
      if (!this.view.state.selection.main.empty) this.timer = this.win.setTimeout(() => this.present(), 40);
      return;
    }
    if (press.found?.lock) e.stopImmediatePropagation();
    // On iOS contenteditable doesn't always emit click after a finger tap.
    if (press.touch && press.found) {
      this.touched = Date.now();
      const picked = press.found;
      this.timer = this.win.setTimeout(() => {
        this.press = undefined;
        this.activate(picked, press.y);
      }, 30);
    }
  };
  private click = (e: MouseEvent) => {
    const press = this.press;
    this.press = undefined;
    if (!this.ready || e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (Date.now() - this.touched < 450 && (!press || press.touch)) {
      avoidDefault(e);
      return;
    }
    if (press?.moving) return;
    const found = press?.found || find(this.view, e.target as HTMLElement, { x: e.clientX, y: e.clientY });
    if (found?.lock) avoidDefault(e);
    if (found || !this.view.state.selection.main.empty) this.activate(found, e.clientY);
  };
  private activate(found: Found | null, y: number) {
    if (!this.ready) return;
    const task = found?.hit.find((t) => t.kind === 'task');
    if (task && found?.tick) {
      const d = read(this.view.state.doc);
      if (!/^[ xX]$/.test(task.mark || '')) {
        this.present(found, y);
        return;
      }
      try {
        this.view.dispatch({
          changes: update(d.source, d.tokens, task, 'toggle'),
          userEvent: 'input.inkline',
        });
      } catch (e) {
        new Notice(String(e));
      }
      return;
    }
    this.present(found, y);
  }
  present(found: Found | null = null, y?: number, initial?: 'link' | 'style') {
    if (!this.ready) return;
    this.hide();
    const v = this.view,
      s = v.state,
      doc = s.doc,
      path = sourcePath(s);
    if (s.selection.ranges.length !== 1) return;
    const data = read(doc),
      sel = s.selection.main;
    // An intercepted widget leaves the old editor selection intact. Always
    // use the object that was actually pressed rather than that old selection.
    const range =
      found && (sel.empty || found.lock)
        ? { from: found.pos, to: found.pos }
        : { from: sel.from, to: sel.to };
    const isRange = range.from !== range.to;
    const hit = isRange
      ? data.tokens.filter((t) => t.start <= range.from && t.end >= range.to)
      : found?.hit || near(data.tokens, range.from);
    if (!hit.length && !isRange && !initial) return;
    if (
      isRange &&
      hit.some((t) => ['frontmatter', 'fence', 'math', 'mathBlock', 'comment', 'html'].includes(t.kind))
    )
      return;
    const focusToken = hit.find((t) => looks.includes(t.kind)) || hit[0];
    const el = !isRange ? found?.node : undefined;
    const index = el
      ? Array.from(el.getClientRects()).findIndex((b) => y != null && b.top <= y && y <= b.bottom)
      : -1;
    const anchor = () => {
      if (el?.isConnected) {
        const rect = el.getClientRects()[index] || bounds(el);
        if (rect && rect.height > 0) return rect;
      }
      if (!v.dom.isConnected || v.state.doc !== doc) return null;
      return textAnchor(v, !isRange && focusToken ? { from: focusToken.start, to: focusToken.end } : range);
    };
    if (el && !el.classList.contains('cm-line')) el.classList.add('inkline-picked');
    const pop = (this.popup = new Popup(v.dom.ownerDocument, anchor, () => {
      el?.classList.remove('inkline-picked');
      if (this.popup === pop) this.popup = undefined;
    }));
    const commit = (edits: Edit[], retain = false) => {
      if (
        this.closed ||
        !v.dom.isConnected ||
        this.popup !== pop ||
        v.state.doc !== doc ||
        path !== sourcePath(v.state) ||
        !this.ready
      )
        throw Error('笔记或光标环境已变化，请重新选择。');
      if (!edits.length) {
        pop.close();
        return;
      }
      const changes = s.changes(edits);
      // Keep the original run as a selection after removing its last style.
      // Otherwise the still-visible toolbar would be detached from the text.
      const run = !isRange && retain ? hit.find((t) => looks.includes(t.kind)) : null;
      const a = changes.mapPos(run?.start ?? range.from, 1),
        b = changes.mapPos(run?.end ?? range.to, -1);
      const from = Math.min(a, b),
        to = Math.max(a, b);
      const selection =
        (isRange || run) && retain ? EditorSelection.range(from, to) : EditorSelection.cursor(a);
      pop.close();
      v.dispatch({ changes, selection, annotations: Transaction.userEvent.of('input.inkline') });
      if (retain) {
        const after = v.state.doc;
        this.timer = this.win.setTimeout(() => {
          if (this.ready && v.state.doc === after) this.present(null, undefined, 'style');
        }, 30);
      }
    };
    try {
      actions(
        pop,
        { ...data, range, hit, app: this.owner.app, win: this.win, cell: found?.cell, path, commit },
        initial,
      );
    } catch (e) {
      pop.close();
      new Notice(e instanceof Error ? e.message : '暂时无法编辑此处。');
    }
  }
}
/** Never let a single keystroke delete the invisible destination or a whole
 * embedded file reference. Stop at that boundary and offer explicit actions. */
function protect(view: EditorView, dir: -1 | 1, interaction: Interaction | null) {
  const s = view.state;
  if (!interaction?.ready || s.selection.ranges.length !== 1 || !s.selection.main.empty) return false;
  const caret = s.selection.main.head;
  const { tokens } = read(s.doc);
  // Clean up an empty style after its last visible character is deleted.
  // Do not consume an enclosing link or its hidden destination.
  let last = tokens.find(
    (t) =>
      looks.includes(t.kind) &&
      (dir < 0 ? t.end === caret : t.start === caret) &&
      t.end - t.start <= 2 &&
      Array.from(s.doc.sliceString(t.start, t.end)).length === 1,
  );
  if (last) {
    for (let i = tokens.length - 1; i >= 0; i--) {
      const outer = tokens[i];
      if (looks.includes(outer.kind) && outer.start === last.from && outer.end === last.to) last = outer;
    }
    view.dispatch({
      changes: { from: last.from, to: last.to },
      selection: { anchor: last.from },
      userEvent: dir < 0 ? 'delete.backward' : 'delete.forward',
    });
    return true;
  }
  const token = tokens.find(
    (t) =>
      t.kind !== 'frontmatter' &&
      t.kind !== 'escape' &&
      (t.hide.some((h) => (dir < 0 ? h.to === caret : h.from === caret)) ||
        (lockedKinds.includes(t.kind) && (dir < 0 ? t.to === caret : t.from === caret))),
  );
  if (!token) return false;
  if (looks.includes(token.kind) || ['link', 'wiki'].includes(token.kind)) {
    // First navigate through a hidden delimiter. A subsequent deletion then
    // affects a visible character, not the asterisks or URL.
    const dest =
      dir < 0 ? (caret === token.to ? token.end : token.from) : caret === token.from ? token.start : token.to;
    if (dest !== caret) view.dispatch({ selection: { anchor: dest }, userEvent: 'select.inkline' });
  } else interaction.present({ pos: token.start, hit: [token], lock: true, tick: false });
  return true;
}

export default class Inkline extends Plugin {
  on = true;
  private status?: HTMLElement;
  async onload() {
    this.on = (await this.loadData())?.enabled !== false;
    const interactions = ViewPlugin.define((v) => new Interaction(v, this));
    this.registerEditorExtension([
      display(this.app, () => this.on),
      interactions,
      Prec.highest(
        keymap.of([
          { key: 'Backspace', run: (view) => protect(view, -1, view.plugin(interactions)) },
          { key: 'Delete', run: (view) => protect(view, 1, view.plugin(interactions)) },
        ]),
      ),
    ]);
    this.addCommand({ id: 'toggle', name: '开启或暂停行间', callback: () => this.toggle() });
    for (const type of ['auto', 'link', 'style'] as const) {
      this.addCommand({
        id: 'show-' + type,
        name: type === 'link' ? '添加或编辑链接' : type === 'style' ? '文字样式' : '打开格式工具条',
        editorCheckCallback: (checking, editor: Editor) => {
          const v = (editor as Editor & { cm?: EditorView }).cm;
          if (!v?.plugin || !isMutable(v) || !this.on) return false;
          const control = v.plugin(interactions);
          if (!checking && control) control.present(null, undefined, type === 'auto' ? undefined : type);
          return !!control;
        },
      });
    }
    if (!Platform.isMobile) {
      this.status = this.addStatusBarItem();
      this.status.addClass('mod-clickable');
      this.status.setAttribute('aria-label', '开启或暂停行间');
      this.registerDomEvent(this.status, 'click', () => this.toggle());
      this.paint();
    }
  }
  private paint() {
    this.status?.setText(this.on ? '行间 · 已开启' : '行间 · 已暂停');
  }
  private async toggle() {
    this.on = !this.on;
    this.app.workspace.updateOptions();
    this.paint();
    try {
      await this.saveData({ enabled: this.on });
    } catch {
      new Notice('行间开关仅本次生效，设置保存失败。');
    }
    new Notice(this.on ? '行间已开启' : '行间已暂停');
  }
}
