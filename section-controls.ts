import { setIcon } from 'obsidian';
import { splitEntry, type Branch, type Run } from './section-model';
import type { SectionUI } from './section-ui';

function box(parent: HTMLElement, cls: string) {
  const el = parent.ownerDocument.createElement('div');
  el.className = cls;
  parent.appendChild(el);
  return el;
}

function control(parent: HTMLElement, label: string, icon: string, run: () => void, text = '') {
  const b = parent.ownerDocument.createElement('button');
  b.className = 'inkline-choice';
  b.type = 'button';
  b.setAttribute('aria-label', label);
  if (icon) setIcon(b, icon);
  if (text) b.append(text);
  b.onclick = e => {
    e.stopPropagation();
    run();
  };
  parent.appendChild(b);
  return b;
}

function modes(parent: HTMLElement, label: string) {
  const el = box(parent, 'inkline-modes');
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', label);
  return el;
}

/** The chapter toolbar is shared by the native tab view and the mind map. */
export function modeBar(root: HTMLElement, mode: 'tabs' | 'map', ui: SectionUI) {
  const bar = modes(root, '此标题下的视图');
  for (const [key, label, icon] of [
    ['plain', '原文', 'align-left'],
    ['tabs', '多标签', 'panels-top-left'],
    ['map', '思维导图', 'network'],
  ] as const) {
    const b = control(bar, label, icon, () => {
      if (key !== mode) ui.mode(key);
    }, label);
    b.setAttribute('aria-pressed', String(mode === key));
    if (key === 'tabs' && !ui.canTab) {
      b.disabled = true;
      b.title = '请先添加子标题';
    }
  }
}

/** Only replace the active label while renaming. Never mount a second
 * editor for the tab body, which remains an ordinary Markdown document. */
function rename(button: HTMLButtonElement, node: Branch, ui: SectionUI) {
  const field = ui.field({ from: node.start, to: node.end }, '子标题');
  field.classList.add('inkline-tab-name');
  field.addEventListener('blur', () => {
    // The enclosing editor commits on focusout, which follows blur.
    // Removing the field synchronously would detach that event's target.
    queueMicrotask(() => {
      if (field.isConnected) {
        button.hidden = false;
        field.remove();
        ui.measure();
      }
    });
  }, { once: true });
  button.hidden = true;
  button.after(field);
  ui.edit(field, true);
  ui.measure();
}

export function drawTabs(root: HTMLElement, title: Branch, active: Branch, ui: SectionUI) {
  modeBar(box(root, 'inkline-mode-row'), 'tabs', ui);
  const row = box(root, 'inkline-tabs');
  const list = box(row, 'inkline-tab-list');
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', '直属子标题');
  const children = title.kids.filter(n => n.kind === 'heading');
  const buttons = children.map((node, i) => {
    const current = node.from === active.from;
    const text = ui.label({ from: node.start, to: node.end }) || '子标题';
    const tab = control(list, text, '', () => current ? rename(tab, node, ui) : ui.select(node));
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(current));
    tab.tabIndex = current ? 0 : -1;
    tab.title = current ? '编辑当前子标题' : text;
    const name = tab.ownerDocument.createElement('span');
    name.textContent = text;
    tab.appendChild(name);
    if (current) {
      const pencil = tab.ownerDocument.createElement('span');
      setIcon(pencil, 'pencil');
      tab.appendChild(pencil);
    }
    // Arrow keys move focus, Enter or Space activates the focused tab.
    tab.onkeydown = e => {
      const count = buttons.length;
      const next = e.key === 'ArrowLeft' ? (i + count - 1) % count
        : e.key === 'ArrowRight' ? (i + 1) % count
          : e.key === 'Home' ? 0 : e.key === 'End' ? count - 1 : -1;
      if (next < 0) return;
      e.preventDefault();
      e.stopPropagation();
      buttons[next].focus();
    };
    return tab;
  });
  control(row, '添加子标题', 'plus', () => ui.addTab()).classList.add('inkline-add-tab');
  // A long outline should not push all editable content below the fold.
  // Scroll the strip alone so changing tabs never jumps the note.
  if (buttons.length <= 6) return () => {};
  list.classList.add('inkline-scroll-tabs');
  const observer = new root.ownerDocument.defaultView!.ResizeObserver(() => {
    const selected = list.querySelector<HTMLElement>('.inkline-tab-name, [aria-selected=true]:not([hidden])');
    if (selected) list.scrollLeft = selected.offsetLeft + (selected.offsetWidth - list.clientWidth) / 2;
  });
  observer.observe(list);
  return () => observer.disconnect();
}

/** Show spaces explicitly in the choices and sample, never in the stored separator. */
function visible(s: string) {
  return s.replaceAll(' ', '␠');
}

function configure(run: Run, ui: SectionUI) {
  const choices = [' | ', '|', ' → ', '：'];
  let presets: HTMLButtonElement[] | undefined;
  ui.popup().form('时间线分隔符', [{ key: 'separator', label: '匹配文字', value: ui.separator }], v => {
    if (!v.separator) throw Error('请输入分隔符。');
    ui.configure(v.separator);
  }, {
    confirm: '应用',
    preview({ separator }, el) {
      const card = el.closest<HTMLElement>('.inkline-card')!;
      const field = card.querySelector<HTMLInputElement>('input[name="separator"]')!;
      if (!presets) {
        card.classList.add('inkline-split-card');
        field.maxLength = 20;
        field.spellcheck = false;
        const group = box(el.parentElement!, 'inkline-split-choices');
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', '常用分隔符');
        presets = choices.map(value => control(group, visible(value), '', () => {
          field.value = value;
          field.dispatchEvent(new field.ownerDocument.defaultView!.Event('input', { bubbles: true }));
          field.focus({ preventScroll: true });
          field.select();
        }, visible(value)));
        const help = box(el.parentElement!, 'inkline-help');
        help.textContent = '␠ 表示一个空格。只在首个匹配处拆分。';
        el.before(group, help);
        el.setAttribute('aria-live', 'polite');
      }
      presets.forEach((b, i) => b.setAttribute('aria-pressed', String(separator === choices[i])));
      card.querySelector<HTMLButtonElement>('.inkline-save')!.disabled = !separator;
      let count = 0;
      let sample: ReturnType<typeof splitEntry>;
      if (separator) for (const item of run.items) {
        const match = splitEntry(ui.source, item, separator);
        if (match) {
          sample ??= match;
          count++;
        }
      }
      const heading = box(el, 'inkline-split-count');
      heading.textContent = '匹配 ' + count + ' / ' + run.items.length + ' 项';
      if (sample) {
        const { label, body } = sample;
        const mark = el.ownerDocument.createElement('span');
        mark.textContent = visible(separator);
        el.append(ui.label(label), mark, ui.label(body));
      } else el.append(separator ? '未匹配的条目会按原列表显示。' : '请输入分隔符。');
    },
  });
}

/** Each row keeps its original marker and source boundaries. Unmatched
 * entries and nested content stay editable without manufacturing tasks. */
function entry(parent: HTMLElement, node: Branch, ui: SectionUI, top: boolean) {
  const parts = top ? splitEntry(ui.source, node, ui.separator) : undefined;
  const row = box(parent, parts ? 'inkline-entry inkline-clock' : 'inkline-entry');
  row.setAttribute('role', 'listitem');
  if (parts) {
    const label = ui.field(parts.label, '时间标签');
    label.classList.add('inkline-time-label');
    row.appendChild(label);
  }
  const mark = box(row, 'inkline-position');
  if (node.kind === 'task') mark.appendChild(ui.check(node, !!parts));
  else if (node.kind === 'list') {
    const prefix = node.token?.mark ?? '-';
    mark.textContent = /^\d/.test(prefix) ? prefix : '•';
  }
  const content = box(row, 'inkline-entry-text');
  const unsafeEmbed = node.token?.kind === 'embed' &&
    (node.token.size || node.token.start === node.token.from + 3);
  if (node.kind === 'block' || unsafeEmbed) content.appendChild(ui.block(node));
  else {
    if (node.kind === 'image') {
      const image = ui.image(node);
      if (image) content.appendChild(image);
    }
    const label = node.kind === 'task' ? '任务内容' : node.kind === 'list' ? '列表项'
      : node.kind === 'image' ? '图片说明' : '正文';
    content.appendChild(ui.field(parts?.body ?? { from: node.start, to: node.end }, label));
  }
  if (node.kids.length) {
    const nested = box(content, 'inkline-entry-kids');
    nested.setAttribute('role', 'list');
    for (const child of node.kids) entry(nested, child, ui, false);
  }
  return !!parts;
}

export function drawTimeline(root: HTMLElement, run: Run, ui: SectionUI) {
  const header = box(root, 'inkline-mode-row');
  const bar = modes(header, '此列表的视图');
  control(bar, '列表', 'list', () => ui.mode('plain'), '列表').setAttribute('aria-pressed', 'false');
  control(bar, '时间线', 'clock', () => {}, '时间线').setAttribute('aria-pressed', 'true');
  control(bar, '时间线分隔符', 'sliders-horizontal', () => configure(run, ui)).classList.add('inkline-split');
  const list = box(root, 'inkline-timeline');
  list.setAttribute('role', 'list');
  const { items } = run;
  const { page } = ui;
  const limit = Math.min(page.limit, items.length);
  let unmatched = 0;
  // Count the complete list for the match hint, but mount editable controls
  // in batches. Subsequent batches append without disturbing earlier drafts.
  for (let i = 0; i < items.length; i++) {
    const matched = i < limit ? entry(list, items[i], ui, true) : splitEntry(ui.source, items[i], ui.separator);
    if (!matched) unmatched++;
  }
  if (unmatched) {
    const hint = box(header, 'inkline-miss');
    hint.setAttribute('role', 'status');
    hint.textContent = unmatched + ' 项未匹配分隔符，保留列表格式';
    header.prepend(hint);
  }
  if (limit < items.length) {
    const more = control(root, '显示更多条目', 'chevron-down', () => {
      const next = Math.min(page.limit + 100, items.length);
      for (let i = page.limit; i < next; i++) entry(list, items[i], ui, true);
      page.limit = next;
      if (next === items.length) more.remove();
      else label.textContent = remaining();
      ui.measure();
    });
    const remaining = () => '显示更多 · 剩余 ' + (items.length - page.limit) + ' 项';
    const label = root.ownerDocument.createElement('span');
    label.textContent = remaining();
    more.classList.add('inkline-more-items');
    more.appendChild(label);
  }
  control(root, '添加任务', 'plus', () => ui.addTask(), '添加任务').classList.add('inkline-add-task');
}
