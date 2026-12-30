import { Editor, Notice, Platform, Plugin, PluginSettingTab, Setting, editorInfoField } from 'obsidian';
import { EditorSelection, EditorState, Prec, Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin, ViewUpdate, keymap } from '@codemirror/view';
import { Popup, type Tool } from './popup';
import { SectionStore, sectionAt, direct, sectionsChanged, validSeparator, defaultSeparator,
  type Mode, type Section } from './section-state';
import { actions } from './actions';
import { blocks, Cell, Edit, looks, Span, Token } from './model';
import { display, linkKinds, live, lockedKinds, read } from './display';
import { bindLinkTaps } from './link-tap';
import { belongsToHost, tableRoot, pinnedCell, selectedCells } from './native';
import { photoTools, type PhotoResult } from './layout-tools';
import { photoDrag, PhotoWidths, pictureNodes } from './layout-view';
import { columnRequests, discardLayoutHistory, historyTools, layoutHistory, recordLayout,
  showColumnMenu, type ColumnRequest } from './column-actions';
import { gripDrag, gripSelector } from './column-entry';
import { columnOptions } from './column-model';

type Point = { x: number; y: number };
type Found = {
  pos: number;
  hit: Token[];
  lock: boolean;
  node?: HTMLElement;
  cell?: Cell;
  cells?: Cell[];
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
  if (belongsToHost(view, el)) return null;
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
    // A native image or editable code block must receive the original gesture.
    lock: hit.some((t) => lockedKinds.includes(t.kind)) || !!el.closest('.inkline-hint'),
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
/** A heading line spans the whole pane. Measure the rendered label instead,
 * including any wrapped lines and inline styles but excluding its markers.
 * This temporary range never changes the editor or the native selection. */
function headingAnchor(view: EditorView, title: Token) {
  if (title.end < view.viewport.from || title.start > view.viewport.to) return null;
  const start = view.domAtPos(title.start),
    end = view.domAtPos(title.end);
  const range = view.dom.ownerDocument.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const rect = range.getBoundingClientRect();
  if (rect.width && rect.height) return rect;
  return textAnchor(view, { from: title.start, to: title.end });
}
function sourcePath(state: EditorState) {
  return state.field(editorInfoField, false)?.file?.path || '';
}
function isMutable(view: EditorView) {
  return (
    !view.dom.closest(tableRoot) &&
    !view.state.readOnly &&
    view.state.facet(EditorView.editable) &&
    live(view.state)
  );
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
  private dragged = false;
  private photoMove?: ReturnType<typeof photoDrag>;
  private endHeadingDrag?: () => void;
  private tableTimer = 0;
  private tableHandle?: Point;
  private resetLinkTap: () => void;
  private closed = false;
  constructor(
    readonly view: EditorView,
    readonly owner: Inkline,
  ) {
    this.win = view.dom.ownerDocument.defaultView!;
    this.abort = new this.win.AbortController();
    const signal = this.abort.signal;
    this.resetLinkTap = bindLinkTaps(
      this.win,
      view.contentDOM,
      signal,
      Platform.isMobile,
      (el, point) => {
        if (
          !this.ready ||
          belongsToHost(view, el) ||
          !el.closest(
            '.inkline-link,.inkline-url,.inkline-wiki,.cm-link,.cm-url,.cm-hmd-internal-link,.cm-underline',
          )
        )
          return;
        const found = find(view, el, { x: point.clientX, y: point.clientY });
        const link = found?.hit.find((t) => linkKinds.includes(t.kind));
        if (found && link) return { from: link.from, show: () => this.activate(found, point.clientY) };
      },
      () => {
        this.press = undefined;
        this.hide();
      },
    );
    // Capture before CodeMirror reveals syntax or another editor extension
    // follows a link. Leave normal typing, selection and scrolling to CM.
    const listen = (event: string, run: (e: any) => void, passive = false) =>
      view.dom.addEventListener(event, run, { capture: true, signal, passive });
    listen('pointerdown', this.down);
    listen('pointermove', this.move, true);
    const cancelPress = () => {
      this.press = undefined;
      this.tableHandle = undefined;
      this.dragged = true;
      this.hide();
    };
    listen('pointercancel', cancelPress);
    listen('dragstart', (event: DragEvent) => {
      cancelPress();
      this.clearPhotoMove();
      if (!this.ready || belongsToHost(view, event.target) ||
          !(event.target as Element).closest('.image-embed')) return;
      const { source, photos } = read(view.state.doc);
      this.photoMove = photoDrag(view, event, source, photos);
    }, true);
    listen('dragover', (event: DragEvent) => this.photoMove?.over(event));
    listen('dragleave', () => this.photoMove?.clear(), true);
    listen('drop', (event: DragEvent) => {
      const drag = this.photoMove;
      this.clearPhotoMove();
      if (this.ready) drag?.drop(event);
    });
    listen('dragend', () => this.clearPhotoMove(), true);
    listen('pointerup', this.observeTable, true);
    listen('mouseup', this.observeTable, true);
    listen('click', this.observeTable, true);
    listen('keyup', this.observeTable, true);
    listen('pointerup', this.up);
    listen('mousedown', (e: MouseEvent) => {
      if (!belongsToHost(view, e.target) && this.press?.found?.lock && !this.press.moving && e.button === 0)
        avoidDefault(e);
    });
    listen(
      'touchstart',
      (e: TouchEvent) => {
        if (!belongsToHost(view, e.target) && this.press?.found?.lock) e.stopImmediatePropagation();
      },
      true,
    );
    listen('click', this.click);
    // Virtual keyboards may send beforeinput without a keydown. Never
    // intervene in an ongoing IME composition or non-cancelable mutation.
    listen('beforeinput', (e: InputEvent) => {
      if (belongsToHost(view, e.target) || !e.cancelable || e.isComposing || e.defaultPrevented) return;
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
  hide(cancelTable = true) {
    this.popup?.close();
    this.win.clearTimeout(this.timer);
    if (cancelTable) this.win.clearTimeout(this.tableTimer);
  }
  private clearPhotoMove() {
    this.photoMove?.clear();
    this.photoMove = undefined;
  }
  destroy() {
    this.endHeadingDrag?.();
    this.clearPhotoMove();
    this.closed = true;
    this.hide();
    this.abort.abort();
  }
  update(v: ViewUpdate) {
    if (v.docChanged || !this.owner.on || !live(v.state)) {
      discardLayoutHistory(v.view);
      this.endHeadingDrag?.();
      this.endHeadingDrag = undefined;
      this.clearPhotoMove();
      this.resetLinkTap();
      // Entering a cell can reformat table padding. Close the stale menu but
      // let the pending tap re-read the current table after this transaction.
      this.hide(!v.docChanged || !this.owner.on || !live(v.state));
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
    if (!v.view.hasFocus || !this.ready) return;
    this.win.clearTimeout(this.timer);
    this.timer = this.win.setTimeout(() => {
      // Focus can move into the nested table editor after the outer selection
      // update. Never anchor an outer text toolbar to a moving row or column.
      if (
        !this.view.hasFocus ||
        this.view.dom.querySelector('.cm-table-widget.has-focus,.cm-table-widget.is-dragging')
      )
        return;
      if (this.ready && !this.view.state.selection.main.empty) this.present();
    }, 180);
  }
  /** Read the settled native selection without taking focus from the cell. */
  private observeTable = (event: KeyboardEvent | MouseEvent) => {
    const keyboard = 'key' in event;
    if (keyboard) {
      // Do not rescan a table or reopen the toolbar after each keystroke.
      if (!event.shiftKey && event.key !== 'Shift' && !((event.ctrlKey || event.metaKey) && event.key === 'a'))
        return;
    } else if (event.button !== 0 || this.dragged) return;
    if (!this.ready) return;
    const el = event.target as HTMLElement;
    const root = el.closest<HTMLElement>('.cm-table-widget,.ggt-lp');
    if (!root || !this.view.contentDOM.contains(root) || root.closest('.cm-editor') !== this.view.dom) return;
    if (el.closest('.table-col-btn,.table-row-btn,a,input,button')) return;
    const tapped = keyboard ? null : el.closest<HTMLElement>('td,th');
    const position = tapped ? pinnedCell(tapped) : undefined;
    const file = sourcePath(this.view.state);
    // Even a stationary handle tap has is-dragging at pointerup. Coalesce
    // mouseup and click into one read after the host settles its selection.
    this.win.clearTimeout(this.tableTimer);
    this.tableTimer = this.win.setTimeout(() => {
      if (!this.ready || !root.isConnected || file !== sourcePath(this.view.state) ||
          root.classList.contains('is-dragging')) return;
      const table = root.querySelector<HTMLTableElement>('table');
      if (!table) return;
      const selection = selectedCells(table, tapped, position);
      if (!selection) return;
      const { cells, first } = selection;
      if (cells.length === 1) {
        const text = this.win.getSelection();
        if (keyboard || (text && !text.isCollapsed && table.contains(text.anchorNode))) return;
      }
      const token = near(read(this.view.state.doc).tokens, pos(this.view, root)).find(
        (t) => t.kind === 'table',
      );
      if (!token) return;
      this.present({ pos: token.start, hit: [token], lock: true, node: first, cell: cells[0], cells });
    }, 0);
  };
  private down = (e: PointerEvent) => {
    this.clearPhotoMove();
    this.hide();
    this.press = undefined;
    this.tableHandle = undefined;
    this.dragged = false;
    const grip = (e.target as Element).closest<HTMLElement>(gripSelector);
    if (grip && this.ready && e.isPrimary && e.button === 0 && this.view.contentDOM.contains(grip)) {
      this.endHeadingDrag?.();
      const { doc } = this.view.state, path = sourcePath(this.view.state);
      this.endHeadingDrag = gripDrag(this.view, grip, e,
        () => columnOptions(read(doc), Number(grip.dataset.heading))
          .filter(o => !Platform.isMobile || o.members.length === 2),
        request => { if (path === sourcePath(this.view.state)) this.arrange(request); });
      return;
    }
    if (belongsToHost(this.view, e.target)) {
      if ((e.target as Element).closest('.table-col-drag-handle,.table-row-drag-handle'))
        this.tableHandle = { x: e.clientX, y: e.clientY };
      return;
    }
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
    // A real reorder also highlights an entire axis. Keep it independent of
    // a stationary handle tap without capturing or cancelling native events.
    if (this.tableHandle && Math.hypot(e.clientX - this.tableHandle.x, e.clientY - this.tableHandle.y) > 7)
      this.dragged = true;
    if (this.press && Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) > 7)
      this.press.moving = true;
  };
  private up = (e: PointerEvent) => {
    this.tableHandle = undefined;
    const press = this.press;
    if (!press || !this.ready) return;
    if (press.moving) {
      this.dragged = true;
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
    const grip = (e.target as Element).closest<HTMLElement>(gripSelector);
    if (grip && this.view.contentDOM.contains(grip)) {
      avoidDefault(e);
      if (grip.dataset.suppress && e.detail) return;
      const item = sectionAt(read(this.view.state.doc), Number(grip.dataset.heading), false, true);
      if (item) this.columnMenu(item, grip);
      return;
    }
    if (this.dragged || belongsToHost(this.view, e.target)) return;
    if (Date.now() - this.touched < 450 && (!press || press.touch)) {
      if (press?.found?.lock) avoidDefault(e);
      return;
    }
    if (press?.moving) return;
    const found = press?.found || find(this.view, e.target as HTMLElement, { x: e.clientX, y: e.clientY });
    if (found?.lock) avoidDefault(e);
    if (found || !this.view.state.selection.main.empty) this.activate(found, e.clientY);
  };
  private activate(found: Found | null, y: number) {
    if (!this.ready) return;
    this.present(found, y);
  }
  private arrange(request: ColumnRequest) {
    if (!this.ready || (Platform.isMobile && request.count === 3)) return;
    const v = this.view, store = this.owner.sections, path = sourcePath(v.state);
    const { start, count, cuts } = request;
    this.hide();
    if (!recordLayout(v, store, path, () => store.chooseColumns(path, read(v.state.doc), start, count, cuts))) {
      new Notice('请选择相邻且同级的标题。');
      return;
    }
    v.dispatch({ effects: sectionsChanged.of(null), selection: { anchor: start.from }, userEvent: 'select.inkline' });
  }

  private columnMenu(item: Section, grip?: HTMLElement) {
    const v = this.view, { doc } = v.state, path = sourcePath(v.state);
    if (grip) {
      this.hide();
      const popup = this.popup = new Popup(grip.ownerDocument,
        () => grip.isConnected ? grip.getBoundingClientRect() : null,
        () => { if (this.popup === popup) this.popup = undefined; }, v.scrollDOM);
    }
    if (this.popup && !showColumnMenu(this.popup, read(doc), item, Platform.isMobile, request => {
      if (request && v.state.doc === doc && path === sourcePath(v.state)) this.arrange(request);
    }, undefined, historyTools(v, this.owner.sections, path, this.popup)))
      new Notice('需要两个相邻、同级且有文字的标题。');
  }

  columnCommand(action: 'pair' | 'triple' | 'undo' | 'redo', checking: boolean) {
    if (!this.ready) return false;
    const v = this.view, s = v.state;
    if (action === 'undo' || action === 'redo') {
      if (!checking) this.hide();
      return layoutHistory(v, this.owner.sections, sourcePath(s), action === 'redo', checking);
    }
    if (action === 'triple' && Platform.isMobile) return false;
    const data = read(s.doc);
    const item = sectionAt(data, s.selection.main.head, false);
    if (!item) return false;
    const options = columnRequests(data, item, Platform.isMobile, true)
      .filter(o => o.option.members.length === (action === 'triple' ? 3 : 2));
    const chosen = options.find(o => o.option.start.from === item.from) ?? options[0];
    if (!chosen) return false;
    if (!checking) this.arrange({ start: chosen.option.start, count: action === 'triple' ? 3 : 2 });
    return true;
  }

  private switchView(item: Section, mode: Mode | 'plain') {
    if (!this.ready) return;
    const v = this.view;
    this.hide();
    const path = sourcePath(v.state);
    if ('columns' in item && item.columns && mode === 'plain') {
      recordLayout(v, this.owner.sections, path, () => {
        this.owner.sections.choose(path, item, mode);
        return true;
      });
    } else this.owner.sections.choose(path, item, mode);
    v.dispatch({ effects: sectionsChanged.of(null), selection: { anchor: item.from },
      userEvent: 'select.inkline' });
  }

  /** Commands also work for keyboards and formatted headings where tapping
   * the text opens the inner link or emphasis tools first. */
  sectionCommand(mode: Mode | 'plain', checking: boolean): boolean {
    if (!this.ready) return false;
    const { state } = this.view, data = read(state.doc);
    const pos = state.selection.main.head;
    if (mode === 'plain') {
      const panels = this.owner.sections.panels(sourcePath(state), data, undefined, undefined, Platform.isMobile);
      const item = panels.reverse().find(p => p.from <= pos && p.to >= pos);
      if (!item) return false;
      if (!checking) this.switchView(item, 'plain');
      return true;
    }
    const item = sectionAt(data, pos, mode === 'time');
    if (!item || (mode === 'tabs' && !direct(item.title!).length)) return false;
    if (!checking) this.switchView(item, mode);
    return true;
  }
  present(found: Found | null = null, y?: number, initial?: 'link' | 'style') {
    if (!this.ready) return;
    this.hide();
    const v = this.view,
      s = v.state,
      doc = s.doc,
      path = sourcePath(s);
    if (s.selection.ranges.length !== 1) return;
    if (!found && !initial) {
      // The explicit command works even if typing has dismissed the toolbar.
      const widget = v.contentDOM.querySelector<HTMLElement>('.cm-table-widget.has-focus,.ggt-lp.has-focus');
      const table = widget?.querySelector<HTMLTableElement>('table');
      if (widget && table && widget.closest('.cm-editor') === v.dom) {
        const cell = table.querySelector('.table-cell-wrapper .cm-editor')?.closest<HTMLElement>('td,th');
        const selection = selectedCells(table, cell);
        const token = near(read(doc).tokens, pos(v, widget)).find(t => t.kind === 'table');
        if (token && selection) {
          const { first, cells } = selection;
          found = { pos: token.start, hit: [token], lock: true, node: first, cell: cells[0], cells };
        }
      }
    }
    const data = read(doc),
      sel = s.selection.main;
    // An intercepted widget leaves the old editor selection intact. Always
    // use the object that was actually pressed rather than that old selection.
    const range =
      found && (sel.empty || found.lock || found.cell || found.hit.some(t => t.kind === 'image' || t.kind === 'embed'))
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
    const title = !isRange && focusToken?.kind === 'heading' ? focusToken : undefined;
    const el = !isRange ? found?.node : undefined;
    const index = el
      ? Array.from(el.getClientRects()).findIndex((b) => y != null && b.top <= y && y <= b.bottom)
      : -1;
    const anchor = () => {
      if (!v.dom.isConnected || v.state.doc !== doc) return null;
      if (title) return headingAnchor(v, title);
      if (el?.isConnected) {
        const rect = el.getClientRects()[index] || bounds(el);
        if (rect && rect.height > 0) return rect;
      }
      return textAnchor(v, !isRange && focusToken ? { from: focusToken.start, to: focusToken.end } : range);
    };
    if (el && !el.classList.contains('cm-line')) el.classList.add('inkline-picked');
    const pop = (this.popup = new Popup(
      v.dom.ownerDocument,
      anchor,
      () => {
        el?.classList.remove('inkline-picked');
        if (this.popup === pop) this.popup = undefined;
      },
      title ? v.scrollDOM : undefined,
    ));
    const commit = (edits: Edit[], retain = false, photo?: PhotoResult) => {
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
      const groupStart = photo && changes.mapPos(photo.group.from, -1);
      const selection = (isRange || run) && retain
        ? EditorSelection.range(from, to)
        : EditorSelection.cursor(groupStart ?? a);
      pop.close();
      v.dispatch({ changes, selection, annotations: Transaction.userEvent.of('input.inkline') });
      if (photo && groupStart !== undefined) {
        const after = v.state.doc;
        const group = read(after).photos.find(g => g.from <= groupStart && groupStart <= g.to);
        if (!group) return;
        if (photo.write && group.body) {
          v.dispatch({ selection: { anchor: group.body.from }, scrollIntoView: true });
          v.focus();
          return;
        }
        // Re-anchor to the new native widget after the host has redrawn it.
        // A tap elsewhere, a document switch or another edit cancels this.
        this.timer = this.win.setTimeout(() => {
          if (!this.ready || v.state.doc !== after || sourcePath(v.state) !== path) return;
          const token = group.images[photo.pick];
          const node = token && pictureNodes(v, [token])[0];
          if (node) this.present({ pos: token.start, hit: [token], lock: false, node });
        }, 48);
        return;
      }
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
        {
          ...data,
          range,
          hit,
          app: this.owner.app,
          win: this.win,
          cell: found?.cell,
          cells: found?.cells,
          views: (t) => {
            const item = sectionAt(data, t.from, t.kind !== 'heading', true);
            if (!item) return [];
            const option = (mode: Mode, label: string, icon: string): Tool => ({
              label, text: label, icon,
              run: () => {
                if (this.popup === pop && v.state.doc === doc && sourcePath(v.state) === path)
                  this.switchView(item, mode);
              },
            });
            if (item.run) return [option('time', '时间线', 'clock')];
            const row = [option('map', '思维导图', 'network')];
            if (direct(item.title!).length) row.unshift(option('tabs', '多标签', 'panels-top-left'));
            if (columnRequests(data, item, Platform.isMobile, true).length) row.unshift({
              label: '标题分栏', text: '分栏', icon: 'columns-2',
              run: () => {
                if (this.popup === pop && v.state.doc === doc && sourcePath(v.state) === path) this.columnMenu(item);
              },
            });
            return row;
          },
          image: t => {
            const node = pictureNodes(v, [t])[0] ?? el?.closest('.image-embed,.external-embed,.internal-embed');
            return node?.querySelector('img') ?? undefined;
          },
          photo: (t, more, copy) => {
            const group = data.photos.find(g => g.images.includes(t));
            if (!group) return false;
            photoTools(pop, v, this.owner.widths, path, data.source, group, group.images.indexOf(t),
              (edits, result) => commit(edits, false, result), more, copy);
            return true;
          },
          path,
          commit,
        },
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
  if (tokens.some((t) => t.kind === 'table' && t.from <= caret && caret <= t.to)) return false;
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
      !['list', 'task', 'table', 'fence', 'embed', 'image'].includes(t.kind) &&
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
  } else interaction.present({ pos: token.start, hit: [token], lock: true });
  return true;
}

export default class Inkline extends Plugin {
  on = true;
  widths!: PhotoWidths;
  sections!: SectionStore;
  private status?: HTMLElement;
  async onload() {
    this.on = (await this.loadData())?.enabled !== false;
    this.widths = new PhotoWidths(this.app);
    this.sections = new SectionStore(this.app);
    this.register(() => this.sections.flush());
    this.registerEvent(this.app.vault.on('rename', (f, old) => this.sections.rename(old, f.path)));
    this.registerEvent(this.app.vault.on('delete', f => this.sections.rename(f.path, '')));
    this.addSettingTab(new SectionSettings(this));
    const interactions = ViewPlugin.define((v) => new Interaction(v, this));
    this.registerEditorExtension([
      display(this.app, () => this.on, this.widths, this.sections),
      interactions,
      Prec.highest(
        keymap.of([
          { key: 'Backspace', run: (view) => protect(view, -1, view.plugin(interactions)) },
          { key: 'Delete', run: (view) => protect(view, 1, view.plugin(interactions)) },
        ]),
      ),
    ]);
    this.addCommand({ id: 'toggle', name: '开启或暂停行间', callback: () => this.toggle() });
    for (const [mode, id, name] of [
      ['pair', 'section-columns', '同级标题排成两栏'],
      ['triple', 'section-columns-3', '同级标题排成三栏'],
      ['undo', 'column-undo', '撤销标题分栏调整'],
      ['redo', 'column-redo', '重做标题分栏调整'],
    ] as const) {
      if (mode === 'triple' && Platform.isMobile) continue;
      this.addCommand({ id, name, editorCheckCallback: (checking, editor) => {
        const v = (editor as Editor & { cm?: EditorView }).cm;
        return v?.plugin?.(interactions)?.columnCommand(mode, checking) ?? false;
      } });
    }
    for (const [mode, name] of [
      ['tabs', '将当前章节显示为多标签'], ['map', '将当前章节显示为思维导图'],
      ['time', '将当前列表显示为时间线'], ['plain', '恢复当前区域的原文视图'],
    ] as const) {
      this.addCommand({ id: 'section-' + mode, name, editorCheckCallback: (checking, editor) => {
        const v = (editor as Editor & { cm?: EditorView }).cm;
        return v?.plugin?.(interactions)?.sectionCommand(mode, checking) ?? false;
      } });
    }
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

class SectionSettings extends PluginSettingTab {
  constructor(private readonly owner: Inkline) {
    super(owner.app, owner);
  }
  display() {
    this.containerEl.empty();
    const store = this.owner.sections;
    new Setting(this.containerEl)
      .setName('时间线默认分隔符')
      .setDesc('新时间线按首次匹配拆分标签和内容。空格参与匹配，默认是空格、竖线、空格。已有时间线可以单独设置。')
      .addText(input => {
        input.inputEl.maxLength = 20;
        input.setValue(store.separator).onChange(v => store.setDefault(v));
        input.inputEl.onblur = () => {
          if (!validSeparator(input.getValue())) input.setValue(store.separator);
        };
      })
      .addButton(b => b.setButtonText('恢复默认').onClick(() => {
        store.setDefault(defaultSeparator);
        this.display();
      }));
  }
}
