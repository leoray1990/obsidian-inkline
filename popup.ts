import { Platform, loadPrism, setIcon } from 'obsidian';
import { enhanceCodePanel } from './code-panel';

export interface Tool {
  label: string;
  icon?: string;
  text?: string;
  active?: boolean;
  danger?: boolean;
  color?: string;
  run: () => void;
}

export interface CopyGroup {
  title?: string;
  buttons: Tool[];
}

export interface Field {
  key: string;
  label: string;
  value: string;
  /** Wrapped fields show a long single-line Markdown value across several visual lines. */
  type?: 'text' | 'wrap' | 'textarea' | 'select' | 'number';
  options?: string[];
  required?: boolean;
  placeholder?: string;
  inlineStyle?: (
    value: string,
    from: number,
    to: number,
    action: string,
  ) => { value: string; from: number; to: number };
}

type Values = Record<string, string>;
type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
interface FormOptions {
  content?: (body: HTMLElement) => void;
  /** Enhance the finished fields and optionally choose the first focus target. */
  setup?: (body: HTMLElement) => HTMLElement | void;
  code?: boolean;
  hint?: string;
  confirm?: string;
  danger?: boolean;
  preview?: (values: Values, el: HTMLElement) => void;
}

/** Keep every node, listener and viewport in the editor's own pop-out window. */
function child<K extends keyof HTMLElementTagNameMap>(
  parent: HTMLElement,
  tag: K,
  cls: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = parent.ownerDocument.createElement(tag);
  node.className = cls;
  if (text !== undefined) node.textContent = text;
  parent.appendChild(node);
  return node;
}

function button(parent: HTMLElement, cls: string, label: string, run: () => void) {
  const el = child(parent, 'button', cls);
  el.type = 'button';
  el.setAttribute('aria-label', label);
  el.addEventListener('click', (e) => {
    // Consume the click before an action replaces this button or closes the popover.
    e.stopPropagation();
    run();
  });
  return el;
}

function makeField(parent: HTMLElement, field: Field): Control {
  const label = child(parent, 'label', 'inkline-field', field.label);
  let el: Control;
  if (field.type === 'select') {
    const select = child(label, 'select', 'inkline-input');
    // Preserve custom values (e.g. a language outside the suggested list) on save.
    const choices = field.options ?? [];
    for (const value of choices.includes(field.value) ? choices : [field.value, ...choices]) {
      child(select, 'option', '', value).value = value;
    }
    el = select;
  } else {
    if (field.type === 'textarea' || field.type === 'wrap') {
      el = child(label, 'textarea', 'inkline-input');
      el.rows = field.type === 'wrap' ? 2 : 4;
      if (field.type === 'wrap') {
        el.classList.add('inkline-wrapped');
        el.enterKeyHint = 'done';
        if (field.key === 'target') {
          el.spellcheck = false;
          el.autocapitalize = 'off';
          el.setAttribute('autocorrect', 'off');
        }
      }
    } else {
      el = child(label, 'input', 'inkline-input');
      el.type = field.type ?? 'text';
      if (el.type === 'number') el.step = 'any';
    }
    el.placeholder = field.placeholder ?? '';
  }
  el.name = field.key;
  el.value = field.value;
  el.required = !!field.required;
  el.autocomplete = 'off';
  return el;
}

/** A single floating surface. Switching pages retains the caller's selection and anchor. */
export class Popup {
  private readonly win: Window & typeof globalThis;
  private readonly root: HTMLElement;
  private readonly abort: AbortController;
  private readonly observer?: ResizeObserver;
  private shade?: HTMLElement;
  private frame = 0;
  private closed = false;
  private saving = false;
  private lastRect: DOMRect | null = null;
  private accessory?: { place(): void; dispose(): void };

  /** Keep drag controls outside the editable document. Their lifetime and
   * positioning follow this toolbar, including pop-outs and the soft keyboard. */
  attach(mount: (root: HTMLElement) => { place(): void; dispose(): void }) {
    if (this.closed) return;
    this.accessory?.dispose();
    this.accessory = mount(this.root);
    this.place();
  }

  private clearAccessory() {
    this.accessory?.dispose();
    this.accessory = undefined;
  }

  constructor(
    private readonly doc: Document,
    private readonly anchor: () => DOMRect | null,
    private readonly onClose: () => void,
    private readonly headingPane?: HTMLElement,
  ) {
    this.win = doc.defaultView!;
    this.abort = new this.win.AbortController();
    const { signal } = this.abort;
    this.root = child(doc.body, 'div', 'inkline-pop');
    this.root.hidden = true;
    // Pointer-down alone must never trigger an action. A touch may become a scroll.
    for (const event of [
      'pointerdown',
      'pointerup',
      'click',
      'mousedown',
      'mouseup',
      'touchstart',
      'touchend',
    ]) {
      this.root.addEventListener(event, (e) => e.stopPropagation());
    }
    this.root.addEventListener('mousedown', (e) => {
      if (!this.shade) e.preventDefault(); // Keep the CodeMirror caret while pressing tools.
    });
    doc.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.shade && !e.composedPath().includes(this.root)) this.close();
      },
      { signal, capture: true },
    );
    doc.addEventListener(
      'keydown',
      (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Escape') {
          // Close a language or note suggestion before dismissing the draft.
          if (
            e.target instanceof this.win.HTMLElement &&
            this.root.contains(e.target) &&
            e.target.getAttribute('aria-expanded') === 'true'
          )
            return;
          e.preventDefault();
          e.stopPropagation();
          if (!this.saving) this.close();
        }
      },
      { signal, capture: true },
    );
    doc.addEventListener(
      'scroll',
      (e) => {
        // A user scrolling within a long form must be able to leave the focused field off-screen.
        if (!e.composedPath().includes(this.root)) this.schedule();
      },
      { signal, capture: true, passive: true },
    );
    this.win.addEventListener('pagehide', () => this.close(), { signal });
    this.win.addEventListener('resize', this.schedule, { signal });
    this.win.visualViewport?.addEventListener('resize', this.schedule, { signal });
    this.win.visualViewport?.addEventListener('scroll', this.schedule, { signal });
    if (this.win.ResizeObserver) {
      this.observer = new this.win.ResizeObserver(this.schedule);
      this.observer.observe(this.root);
      if (headingPane) this.observer.observe(headingPane);
    }
  }

  tools(buttons: (Tool | null)[], menuTitle?: string, copies?: CopyGroup[]): void {
    if (this.closed || this.saving) return;
    this.clearAccessory();
    this.shade?.remove();
    this.shade = undefined;
    this.root.replaceChildren();
    this.root.onkeydown = null;
    this.root.className = 'inkline-pop inkline-bar';
    this.root.setAttribute('role', menuTitle ? 'group' : 'toolbar');
    this.root.setAttribute('aria-label', menuTitle || (copies ? '表格工具' : '格式工具'));
    this.root.removeAttribute('aria-modal');
    let row = child(this.root, 'div', 'inkline-row');
    if (copies) {
      // One scroll container keeps every action reachable above a phone keyboard.
      row.classList.add('inkline-table-tools');
      const strip = child(row, 'div', 'inkline-copy-strip');
      for (const group of copies) {
        const set = child(strip, 'div', 'inkline-copy-set');
        set.setAttribute('role', 'group');
        set.setAttribute('aria-label', group.title || group.buttons[0].label);
        if (group.title) child(set, 'span', 'inkline-copy-title', group.title);
        for (const tool of group.buttons) {
          const el = button(set, 'inkline-tool', tool.label, tool.run);
          el.title = tool.label;
          if (tool.icon) setIcon(el, tool.icon);
          child(el, 'span', 'inkline-label', tool.text || tool.label);
        }
      }
      if (buttons.length) row = child(row, 'div', 'inkline-table-actions');
    }
    if (menuTitle) {
      this.root.classList.add('inkline-menu');
      child(row, 'div', 'inkline-menu-title', menuTitle).title = menuTitle;
      this.root.onkeydown = e => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        const options = Array.from(row.querySelectorAll('button'));
        const i = options.indexOf(this.doc.activeElement as HTMLButtonElement);
        options[(i + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus();
      };
    }
    for (const tool of buttons) {
      if (!tool) {
        child(row, 'span', 'inkline-sep').setAttribute('role', 'separator');
        continue;
      }
      const el = button(row, 'inkline-tool', tool.label, tool.run);
      el.title = tool.label;
      if (tool.active !== undefined) el.setAttribute('aria-pressed', String(tool.active));
      if (tool.danger) el.classList.add('inkline-danger');
      if (tool.icon) setIcon(el, tool.icon);
      if (tool.color) {
        if (!tool.icon) el.classList.add('inkline-color');
        const mark = child(el, 'span', tool.icon ? 'inkline-ink' : 'inkline-swatch');
        mark.style.backgroundColor = tool.color;
        if (tool.active && !tool.icon) setIcon(mark, 'check');
      }
      if (menuTitle || tool.text || !el.hasChildNodes()) child(el, 'span', 'inkline-label', tool.text || tool.label);
      if (menuTitle && tool.active) setIcon(child(el, 'span', 'inkline-menu-check'), 'check');
    }
    this.root.hidden = false;
    this.place();
    if (menuTitle) row.querySelector('button')?.focus({ preventScroll: true });
  }

  form(
    title: string,
    fields: Field[],
    submit: (values: Values) => void | Promise<void>,
    opts: FormOptions = {},
  ): void {
    if (this.closed || this.saving) return;
    this.clearAccessory();
    this.root.replaceChildren();
    this.root.className = 'inkline-pop inkline-card';
    if (opts.code || fields.some((field) => field.type === 'wrap')) this.root.classList.add('inkline-wide');
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', title);
    this.root.setAttribute('aria-modal', 'true');
    const cancel = () => {
      if (!this.saving) this.close();
    };
    if (!this.shade) {
      // Dismiss on click (after release), so the same tap cannot activate a link underneath.
      const shade = (this.shade = this.doc.createElement('div'));
      shade.className = 'inkline-shade';
      this.root.before(shade);
      shade.addEventListener('pointerdown', (e) => e.stopPropagation());
      shade.addEventListener('mousedown', (e) => e.preventDefault());
      shade.addEventListener('click', (e) => {
        e.stopPropagation();
        cancel();
      });
    }

    const head = child(this.root, 'div', 'inkline-head', title);
    setIcon(button(head, 'inkline-close', '关闭', cancel), 'x');
    const body = child(this.root, 'div', 'inkline-fields');
    opts.content?.(body);
    const controls = fields.map((field) => makeField(body, field));
    let initial: HTMLElement = opts.setup?.(body) || controls[0];
    if (opts.code) {
      const lang = controls.find((el) => el.name === 'lang');
      const code = controls.find(
        (el): el is HTMLTextAreaElement => el instanceof this.win.HTMLTextAreaElement,
      );
      if (lang instanceof this.win.HTMLInputElement) {
        if (code) {
          this.root.classList.add('inkline-code-card');
          initial = code;
        }
        enhanceCodePanel(lang, code, loadPrism);
      }
    }
    if (opts.hint) child(body, 'div', 'inkline-help', opts.hint);
    const preview = opts.preview && child(body, 'div', 'inkline-preview');
    const error = child(this.root, 'div', 'inkline-error');
    error.setAttribute('role', 'alert');
    const footer = child(this.root, 'div', 'inkline-actions');
    const back = button(footer, 'inkline-cancel', '取消', cancel);
    back.textContent = '取消';
    const confirm = opts.confirm ?? '完成';
    const save = button(footer, 'inkline-save', confirm, () => void apply());
    save.textContent = confirm;
    if (opts.danger) save.classList.add('inkline-danger');

    const values = (): Values => Object.fromEntries(controls.map((el) => [el.name, el.value]));
    const report = (reason: unknown) => {
      error.textContent = reason instanceof Error ? reason.message : String(reason || '请检查输入后再试');
    };
    const refresh = () => {
      error.textContent = '';
      if (!preview || !opts.preview) return;
      preview.replaceChildren();
      try {
        opts.preview(values(), preview);
      } catch (e) {
        report(e);
      }
    };
    const apply = async () => {
      if (this.saving || this.closed) return;
      const invalid = controls.find((el) => !el.validity.valid || (el.required && !el.value.trim()));
      if (invalid) {
        invalid.focus();
        report(invalid.validationMessage || '请填写' + fields[controls.indexOf(invalid)].label);
        return;
      }
      this.saving = true;
      const buttons = Array.from(this.root.querySelectorAll('button'));
      const inputs = [...controls, ...buttons];
      const data = values();
      for (const el of inputs) el.disabled = true;
      try {
        await submit(data);
      } catch (e) {
        if (!this.closed) {
          for (const el of inputs) el.disabled = false;
          report(e);
          save.focus({ preventScroll: true });
        }
        return;
      } finally {
        this.saving = false;
      }
      this.close();
    };

    body.addEventListener('input', refresh);
    // Cell styling changes only the draft until the form is confirmed.
    fields.forEach((field, index) => {
      const edit = field.inlineStyle,
        control = controls[index];
      if (!edit || control instanceof this.win.HTMLSelectElement) return;
      const row = child(body, 'div', 'inkline-cell-tools');
      row.addEventListener('mousedown', (event) => event.preventDefault());
      for (const [action, name, icon] of [
        ['bold', '粗体', 'bold'],
        ['italic', '斜体', 'italic'],
        ['highlight', '高亮', 'highlighter'],
        ['strike', '删除线', 'strikethrough'],
        ['code', '行内代码', 'code'],
        ['clear', '清除格式', 'remove-formatting'],
      ]) {
        const applyStyle = () => {
          try {
            const result = edit(
              control.value,
              control.selectionStart ?? 0,
              control.selectionEnd ?? 0,
              action,
            );
            control.value = result.value;
            control.focus({ preventScroll: true });
            control.setSelectionRange(result.from, result.to);
            refresh();
          } catch (e) {
            report(e);
          }
        };
        setIcon(button(row, 'inkline-tool', name, applyStyle), icon);
      }
    });
    body.addEventListener('focusin', this.schedule);
    // Soft wraps are visual only. Keep Enter to submit, except during IME composition.
    const wrapped = (el: EventTarget | null) =>
      el instanceof this.win.HTMLTextAreaElement && el.classList.contains('inkline-wrapped');
    // Some touch keyboards send a line break without a usable Enter keydown.
    body.addEventListener('beforeinput', (e) => {
      if (e.isComposing || !e.cancelable || !wrapped(e.target)) return;
      if (e.inputType !== 'insertLineBreak' && e.inputType !== 'insertParagraph') return;
      e.preventDefault();
      void apply();
    });
    const keys = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && (e.target instanceof this.win.HTMLInputElement || wrapped(e.target))) {
        e.preventDefault();
        void apply();
      } else if (e.key === 'Tab') {
        const items = this.root.querySelectorAll<HTMLElement>('input, textarea, select, button');
        const first = items[0],
          last = items[items.length - 1];
        if (e.target === (e.shiftKey ? first : last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
    };
    this.root.onkeydown = keys;
    this.root.hidden = false;
    refresh();
    this.place();
    (opts.danger ? back : (initial ?? back)).focus({ preventScroll: true });
  }

  /** Re-measure after pane scrolling, rotation, a preview resize, or the soft keyboard opening. */
  private readonly schedule = () => {
    if (this.frame || this.closed) return;
    this.frame = this.win.requestAnimationFrame(() => {
      this.frame = 0;
      this.place();
    });
  };

  private place(): void {
    if (this.closed || this.root.hidden) return;
    const root = this.root,
      win = this.win;
    const viewport = win.visualViewport;
    const width = viewport?.width ?? win.innerWidth;
    const height = viewport?.height ?? win.innerHeight;
    const x = viewport?.offsetLeft ?? 0,
      y = viewport?.offsetTop ?? 0;
    const mobile = Platform.isMobile || win.innerWidth < 490 || this.doc.body.classList.contains('is-mobile');
    const sheet = mobile && !!this.shade;
    root.classList.toggle('inkline-mobile', mobile);
    root.classList.toggle('inkline-sheet', sheet);
    this.shade?.classList.toggle('inkline-dim', sheet);
    const style = win.getComputedStyle(root);
    const inset = (side: string) => parseFloat(style.getPropertyValue('--inkline-safe-' + side)) || 0;
    const top = y + inset('top') + 6;
    const bottom = y + height - (sheet ? 0 : inset('bottom') + 6);
    let left = x + (sheet ? 0 : inset('left') + 6);
    let right = x + width - (sheet ? 0 : inset('right') + 6);
    // A narrow split pane can wrap a title without resizing the window.
    // Constrain only its toolbar. Edit forms still use the full viewport.
    const pane = !this.shade && this.headingPane?.getBoundingClientRect();
    if (pane) {
      left = Math.max(left, pane.left + 6);
      right = Math.min(right, pane.right - 6);
      if (right <= left) return this.close();
    }
    root.style.setProperty('--inkline-width', Math.max(0, right - left) + 'px');
    root.style.setProperty('--inkline-height', Math.max(0, bottom - top) + 'px');
    const { width: w, height: h } = root.getBoundingClientRect();
    if (sheet) {
      root.style.left = left + 'px';
      root.style.top = Math.max(top, bottom - h) + 'px';
      // When a keyboard shrinks the viewport, scroll the form, never the note.
      const active = this.doc.activeElement;
      const fields = root.querySelector<HTMLElement>('.inkline-fields');
      if (active && fields?.contains(active)) {
        const input = active.getBoundingClientRect(),
          box = fields.getBoundingClientRect();
        if (input.top < box.top || input.height > box.height) fields.scrollTop += input.top - box.top - 4;
        else {
          // Keep a tappable result visible even when the keyboard leaves
          // only a few lines above the footer. Never hide the target itself.
          const results = active.getAttribute('aria-expanded') === 'true' &&
            fields.querySelector<HTMLElement>('.inkline-notes:not([hidden])');
          const bottom = results ? Math.min(results.getBoundingClientRect().bottom, input.bottom + 96) : input.bottom;
          if (bottom > box.bottom)
            fields.scrollTop += Math.min(bottom - box.bottom + 4, Math.max(0, input.top - box.top - 4));
        }
      }
      return;
    }

    const rect = this.anchor();
    if (rect) this.lastRect = rect;
    // A form may outlive a virtualized line. Keep its draft while the editor scrolls.
    if (!this.shade && (!rect || rect.bottom < y || rect.top > y + height)) return this.close();
    const target = rect ?? this.lastRect;
    const cx = target ? (target.left + target.right) / 2 : x + width / 2;
    const centered = cx - w / 2;
    // Keep the arrow on the text even if the toolbar is wider than the title.
    const preferred = pane && target && (w > target.width || centered < left || centered + w > right)
      ? target.left
      : centered;
    const px = Math.max(left, Math.min(preferred, right - w));
    let py = target ? target.top - h - 12 : y + (height - h) / 2;
    // Near the top, leave text and the native table handles free for editing.
    if (target && py < top && (this.shade || target.bottom + 12 + h <= bottom)) py = target.bottom + 12;
    root.classList.toggle('inkline-above', !!target && py >= top && py + h < target.top && py + h <= bottom);
    root.style.left = px + 'px';
    root.style.top = Math.max(top, Math.min(py, bottom - h)) + 'px';
    root.style.setProperty('--inkline-arrow', Math.max(18, Math.min(cx - px, w - 18)) + 'px');
    this.accessory?.place();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearAccessory();
    if (this.frame) this.win.cancelAnimationFrame(this.frame);
    this.abort.abort();
    this.observer?.disconnect();
    this.shade?.remove();
    this.root.remove();
    this.onClose();
  }
}
