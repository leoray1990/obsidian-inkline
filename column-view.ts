import { setIcon } from 'obsidian';
import { defaultCuts, type ColumnPlan } from './column-model';
import type { Token } from './model';
import type { Branch } from './section-model';
import type { SectionUI } from './section-ui';

export interface ColumnUI extends SectionUI {
  readonly mobile: boolean;
  readonly canTriple: boolean;
  readonly tokens: Token[];
  layout(start: number, count: 1 | 2 | 3, cuts?: number[]): void;
  headingMenu(button: HTMLElement, node: Branch): void;
  popup(anchor?: HTMLElement): import('./popup').Popup;
}

function div(parent: HTMLElement, name: string) {
  const el = parent.ownerDocument.createElement('div');
  el.className = name;
  parent.appendChild(el);
  return el;
}

function button(parent: HTMLElement, cls: string, label: string, icon: string, text = '') {
  const el = parent.ownerDocument.createElement('button');
  el.className = 'inkline-choice ' + cls;
  el.type = 'button';
  el.setAttribute('aria-label', label);
  if (icon) setIcon(el, icon);
  if (text) el.append(text);
  parent.appendChild(el);
  return el;
}

function picture(parent: HTMLElement, node: Branch, ui: ColumnUI) {
  const image = ui.image(node);
  if (!image) return parent.append(ui.block(node));
  if (node.token?.size) image.style.width = Number(node.token.size.split('x')[0]) + 'px';
  // Never convert an attachment path into the editable text of a paragraph.
  image.addEventListener('error', () => image.replaceWith(ui.block(node)), { once: true });
  parent.append(image);
}

/** A gallery or an image beside a paragraph has no separate Branch for the
 * picture. Split only at whole, outermost image tokens on the rendered line. */
function inlinePictures(row: HTMLElement, node: Branch, ui: ColumnUI) {
  const { source, tokens } = ui;
  if (!source.slice(node.start, node.end).includes('![')) return false;
  let lo = 0, hi = tokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tokens[mid].from < node.start) lo = mid + 1;
    else hi = mid;
  }
  let group: HTMLElement | undefined;
  let at = node.start, covered = at;
  function text(end: number) {
    while (at < end && /\s/.test(source[at])) at++;
    while (end > at && /\s/.test(source[end - 1])) end--;
    if (end > at) group!.append(ui.field({ from: at, to: end }, '正文'));
  }
  function append() {
    let remaining = 12;
    for (; lo < tokens.length && tokens[lo].from < node.end; lo++) {
      const t = tokens[lo];
      if (t.from >= covered && t.to <= node.end && (t.kind === 'image' ||
          (t.kind === 'embed' && /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)(?:[#?]|$)/i.test(t.target ?? '')))) {
        group ??= div(row, 'inkline-column-media');
        // An unusually long gallery should not mount hundreds of requests.
        if (!remaining--) {
          const more = button(group, 'inkline-more-items', '继续显示本行图片', 'chevron-down', '更多图片');
          more.onclick = () => { more.remove(); append(); ui.measure(); };
          return;
        }
        text(t.from);
        picture(group, { kind: 'image', from: t.from, to: t.to, start: t.start, end: t.end, kids: [], token: t }, ui);
        at = t.to;
      }
      covered = Math.max(covered, t.to);
    }
    if (group) text(node.end);
  }
  append();
  return !!group;
}

function heading(parent: HTMLElement, node: Branch, primary: boolean, ui: ColumnUI) {
  const el = div(parent, primary ? 'inkline-column-title' : 'inkline-column-subhead');
  el.setAttribute('role', 'heading');
  el.setAttribute('aria-level', String(node.level));
  el.append(ui.field({ from: node.start, to: node.end }, primary ? '标题' : '子标题'));
  return el;
}

function renderLine(parent: HTMLElement, node: Branch, depth: number, ui: ColumnUI) {
  if (node.kind === 'heading') return heading(parent, node, false, ui);
  const row = div(parent, 'inkline-column-' + node.kind);
  if (depth) row.style.marginInlineStart = 'min(' + (depth * 1.25) + 'em, 24%)';
  if (node.kind === 'block') return row.append(ui.block(node));
  if (node.kind === 'image') return picture(row, node, ui);
  if (node.kind === 'task') {
    const check = ui.check(node);
    if (check.getAttribute('aria-pressed') === 'true') row.classList.add('inkline-column-done');
    row.append(check);
  } else if (node.kind === 'list') {
    const mark = node.token?.mark ?? '';
    div(row, 'inkline-column-mark').textContent = /^\d/.test(mark) ? mark : '•';
  }
  if (!inlinePictures(row, node, ui)) {
    const label = node.kind === 'task' ? '任务内容' : node.kind === 'list' ? '列表项' : '正文';
    row.append(ui.field({ from: node.start, to: node.end }, label));
  }
}

const batch = 60;
const depths = new WeakMap<ColumnUI['page'], number[]>();

/** Iterative, source-ordered paging. A single deeply nested list gets the
 * same budget as a flat section, with no up-front walk over the rest. */
function renderBody(parent: HTMLElement, title: Branch, index: number, ui: ColumnUI) {
  const stack = [{ nodes: title.kids, at: 0, depth: 0 }];
  const pages = depths.get(ui.page) ?? [];
  depths.set(ui.page, pages);
  let shown = 0;
  function append(limit: number) {
    while (stack.length) {
      const frame = stack[stack.length - 1];
      if (frame.at === frame.nodes.length) {
        stack.pop();
        continue;
      }
      if (shown >= limit) {
        const more = button(parent, 'inkline-more-items inkline-column-more', '继续显示本栏', 'chevron-down', '显示更多');
        more.onclick = () => {
          more.remove();
          pages[index] = shown + batch;
          append(pages[index]);
          ui.measure();
        };
        return;
      }
      const node = frame.nodes[frame.at++];
      renderLine(parent, node, frame.depth, ui);
      shown++;
      if (node.kids.length) {
        stack.push({ nodes: node.kids, at: 0, depth: node.kind === 'heading' ? 0 : frame.depth + 1 });
      }
    }
  }
  append(pages[index] ?? batch);
}

function widths(cuts: number[]) {
  return [...cuts, 100].map((value, i) => Math.round(value) - Math.round(cuts[i - 1] ?? 0)).join(' / ');
}

function bound(cuts: number[], i: number, value: number, mobile: boolean) {
  const gap = cuts.length === 2 ? 24 : mobile ? 40 : 31;
  const snap = defaultCuts(cuts.length === 2 ? 3 : 2)[i];
  const min = Math.ceil((cuts[i - 1] ?? 0) + gap), max = Math.floor((cuts[i + 1] ?? 100) - gap);
  return Math.min(max, Math.max(min, Math.abs(value - snap) < 1.45 ? snap : Math.round(value)));
}

function presets(ui: ColumnUI, thumb: HTMLElement, cuts: number[], apply: (next: number[]) => void) {
  const popup = ui.popup(thumb);
  const count = cuts.length === 2 ? 3 : 2;
  const options = count === 2 ? [[50], [40], [60]] : [defaultCuts(3), [25, 75], [40, 70], [30, 60]];
  popup.tools(options.map((next, i) => {
    const label = i ? widths(next) : '等宽';
    return {
      label, text: label, icon: i ? 'columns-' + count : 'equal', active: widths(next) === widths(cuts),
      run() { popup.close(); apply(next); },
    };
  }), '调整栏宽');
  popup.attach(el => {
    el.classList.add('inkline-column-presets');
    thumb.parentElement?.setAttribute('aria-expanded', 'true');
    return {
      place() {},
      dispose() { thumb.parentElement?.setAttribute('aria-expanded', 'false'); },
    };
  });
}

// The host reuses this widget for width-only changes, including undo. Update
// positions and the gesture's current ratios without remounting fields or images.
const bindings = new WeakMap<HTMLElement, (cuts: number[]) => void>();
export function syncColumnWidths(root: HTMLElement, cuts: number[]) {
  bindings.get(root)?.(cuts);
}

export function drawColumns(root: HTMLElement, plan: ColumnPlan, ui: ColumnUI): () => void {
  const win = root.ownerDocument.defaultView!;
  const count = plan.members.length === 3 ? 3 : 2;
  let cuts = plan.cuts;
  const row = div(root, 'inkline-mode-row');
  const bar = div(row, 'inkline-modes inkline-column-modes');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', '同级标题排版');
  for (const [n, text, icon] of [
    [1, '单栏', 'align-left'], [2, '两栏', 'columns-2'], [3, '三栏', 'columns-3'],
  ] as const) {
    if (n === 3 && (ui.mobile || (count !== 3 && !ui.canTriple))) continue;
    const b = button(bar, 'inkline-column-switch', text, icon, text);
    b.setAttribute('aria-pressed', String(n === count));
    b.onclick = () => { if (n !== count) ui.layout(0, n); };
  }

  const grid = div(root, 'inkline-column-grid');
  grid.dataset.count = String(count);
  const columns: HTMLElement[] = [];
  let cancel: (() => void) | undefined;

  function commit(next: number[]) {
    if (next.some((value, i) => value !== cuts[i])) ui.layout(0, count, next);
  }
  function resized(index: number, pos: number) {
    const next = cuts.slice();
    next[index] = bound(cuts, index, pos, ui.mobile);
    return next;
  }

  /** Capture only while pressed. All geometry is read once at press time;
   * the grid and its editor fields do not reflow until pointer release. */
  function drag(b: HTMLButtonElement, index: number, thumb?: HTMLElement) {
    let moved = false;
    b.addEventListener('click', e => {
      if (moved && e.detail) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      e.stopPropagation();
      if (thumb) presets(ui, thumb, cuts, commit);
      else ui.headingMenu(b, plan.members[index]);
    });
    b.onpointerdown = down => {
      if (cancel || down.button !== 0 || !down.isPrimary) return;
      moved = false;
      const id = down.pointerId;
      const rect = grid.getBoundingClientRect();
      if (!rect.width) return;
      const boxes = thumb ? [] : columns.map(el => el.getBoundingClientRect());
      const sign = win.getComputedStyle(grid).direction === 'rtl' ? -1 : 1;
      const abort = new win.AbortController();
      const { signal } = abort;
      const output = b.querySelector('output');
      const origin = cuts[index];
      let frame = 0, target = -1, pos = origin;
      function paint() {
        frame = 0;
        if (thumb && output) {
          b.style.transform = 'translateX(' + ((pos - origin) * rect.width * sign / 100) + 'px)';
          const next = cuts.slice();
          next[index] = pos;
          const label = widths(next);
          if (output.textContent !== label) output.textContent = label;
        } else {
          columns.forEach((part, i) => part.classList.toggle('inkline-column-target',
            target >= 0 && i >= Math.min(target, index) && i <= Math.max(target, index)));
        }
      }
      function move(e: PointerEvent) {
        if (e.pointerId !== id) return;
        const dx = e.clientX - down.clientX;
        if (!moved) {
          if (Math.hypot(dx, e.clientY - down.clientY) < 5) return;
          moved = true;
          b.classList.add('inkline-column-dragging');
          if (thumb) b.style.setProperty('--inkline-thumb-y', (down.clientY - rect.top) + 'px');
        }
        if (thumb) pos = bound(cuts, index, origin + dx * 100 * sign / rect.width, ui.mobile);
        else {
          const hit = boxes.findIndex(r => e.clientX >= r.left && e.clientX <= r.right &&
            e.clientY >= r.top && e.clientY <= r.bottom);
          target = hit === index ? -1 : hit;
        }
        if (!frame) frame = win.requestAnimationFrame(paint);
      }
      function end(commitDrag: boolean) {
        abort.abort();
        cancel = undefined;
        if (frame) win.cancelAnimationFrame(frame);
        if (b.hasPointerCapture(id)) b.releasePointerCapture(id);
        if (!moved) return;
        b.classList.remove('inkline-column-dragging');
        b.style.removeProperty('--inkline-thumb-y');
        b.style.transform = '';
        for (const el of columns) el.classList.remove('inkline-column-target');
        if (!commitDrag) return;
        if (thumb) commit(resized(index, pos));
        else if (target >= 0) {
          const span = Math.abs(index - target) + 1;
          if (span === count) commit(defaultCuts(count));
          else ui.layout(Math.min(index, target), span === 3 ? 3 : 2);
        }
      }
      b.setPointerCapture(id);
      cancel = () => end(false);
      b.addEventListener('pointermove', move, { signal, passive: true });
      b.addEventListener('pointerup', e => {
        if (e.pointerId === id) {
          if (moved) move(e);
          end(true);
        }
      }, { signal });
      for (const event of ['pointercancel', 'lostpointercapture'] as const)
        b.addEventListener(event, e => { if (e.pointerId === id) end(false); }, { signal });
      win.addEventListener('blur', cancel, { signal });
      win.addEventListener('resize', cancel, { signal });
      win.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !e.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          end(false);
        }
      }, { capture: true, signal });
    };
  }

  for (const [index, node] of plan.members.entries()) {
    const column = div(grid, 'inkline-column');
    columns.push(column);
    const title = heading(column, node, true, ui);
    const label = '设置「' + title.textContent + '」分栏';
    const grip = button(title, 'inkline-column-grip', label, 'grip-vertical');
    grip.title = '设置分栏或拖到相邻标题';
    drag(grip, index);
    renderBody(column, node, index, ui);
  }

  const dividers = cuts.map((_, index) => {
    const b = button(grid, 'inkline-column-divider', '调整栏宽', '');
    const thumb = root.ownerDocument.createElement('span');
    const output = root.ownerDocument.createElement('output');
    output.setAttribute('aria-hidden', 'true');
    b.append(thumb, output);
    b.setAttribute('aria-expanded', 'false');
    b.title = '点按选择比例，拖动或按左右方向键调宽，Home 恢复等宽';
    drag(b, index, thumb);
    b.onkeydown = e => {
      if (e.isComposing || !['ArrowLeft', 'ArrowRight', 'Home'].includes(e.key)) return;
      e.preventDefault();
      const sign = win.getComputedStyle(grid).direction === 'rtl' ? -1 : 1;
      const delta = (e.key === 'ArrowRight' ? 5 : -5) * sign;
      commit(e.key === 'Home' ? defaultCuts(count) : resized(index, cuts[index] + delta));
    };
    return b;
  });
  function sync(next: number[]) {
    cancel?.();
    cuts = next;
    grid.style.gridTemplateColumns = [...cuts, 100].map((pos, i) =>
      (pos - (cuts[i - 1] ?? 0)) + '%').join(' ');
    dividers.forEach((b, i) => {
      b.style.insetInlineStart = cuts[i] + '%';
      b.setAttribute('aria-label', '调整第 ' + (i + 1) + ' 和 ' + (i + 2) + ' 栏宽度，当前 ' + widths(cuts));
    });
  }
  bindings.set(root, sync);
  sync(cuts);
  return () => {
    cancel?.();
    bindings.delete(root);
  };
}
