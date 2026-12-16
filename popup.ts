import { Platform, setIcon } from 'obsidian';

export interface Tool {
  label: string;
  icon?: string;
  text?: string;
  active?: boolean;
  danger?: boolean;
  color?: string;
  run: () => void;
}

export interface Field {
  key: string;
  label: string;
  value: string;
  type?: 'text' | 'textarea' | 'select' | 'number';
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
    if (field.type === 'textarea') {
      el = child(label, 'textarea', 'inkline-input');
      el.rows = 4;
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

  constructor(
    private readonly doc: Document,
    private readonly anchor: () => DOMRect | null,
    private readonly onClose: () => void,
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
    }
  }

  tools(buttons: (Tool | null)[]): void {
    if (this.closed || this.saving) return;
    this.shade?.remove();
    this.shade = undefined;
    this.root.replaceChildren();
    this.root.onkeydown = null;
    this.root.className = 'inkline-pop inkline-bar';
    this.root.setAttribute('role', 'toolbar');
    this.root.setAttribute('aria-label', '格式工具');
    this.root.removeAttribute('aria-modal');
    const row = child(this.root, 'div', 'inkline-row');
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
      if (tool.text || !el.hasChildNodes()) child(el, 'span', 'inkline-label', tool.text || tool.label);
    }
    this.root.hidden = false;
    this.place();
  }

  form(
    title: string,
    fields: Field[],
    submit: (values: Values) => void | Promise<void>,
    opts: FormOptions = {},
  ): void {
    if (this.closed || this.saving) return;
    this.root.replaceChildren();
    this.root.className = 'inkline-pop inkline-card';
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
    const controls = fields.map((field) => makeField(body, field));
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
    // A multiline field owns Enter. A composing IME must finish choosing its character first.
    const keys = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && e.target instanceof this.win.HTMLInputElement) {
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
    (opts.danger ? back : (controls[0] ?? back)).focus({ preventScroll: true });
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
    const left = x + (sheet ? 0 : inset('left') + 6);
    const right = x + width - (sheet ? 0 : inset('right') + 6);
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
        else if (input.bottom > box.bottom) fields.scrollTop += input.bottom - box.bottom + 4;
      }
      return;
    }

    const rect = this.anchor();
    if (rect) this.lastRect = rect;
    // A form may outlive a virtualized line. Keep its draft while the editor scrolls.
    if (!this.shade && (!rect || rect.bottom < y || rect.top > y + height)) return this.close();
    const target = rect ?? this.lastRect;
    const cx = target ? (target.left + target.right) / 2 : x + width / 2;
    const px = Math.max(left, Math.min(cx - w / 2, right - w));
    let py = target ? target.top - h - 12 : y + (height - h) / 2;
    // Use the entire window, including the navigation area, before flipping the card.
    if (target && this.shade && py < top) py = target.bottom + 12;
    root.classList.toggle('inkline-above', !!target && py >= top && py + h < target.top && py + h <= bottom);
    root.style.left = px + 'px';
    root.style.top = Math.max(top, Math.min(py, bottom - h)) + 'px';
    root.style.setProperty('--inkline-arrow', Math.max(18, Math.min(cx - px, w - 18)) + 'px');
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.frame) this.win.cancelAnimationFrame(this.frame);
    this.abort.abort();
    this.observer?.disconnect();
    this.shade?.remove();
    this.root.remove();
    this.onClose();
  }
}
