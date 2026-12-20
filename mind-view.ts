import { setIcon } from 'obsidian';
import { modeBar } from './section-controls';
import { type Branch, splitEntry } from './section-model';
import type { SectionUI } from './section-ui';

const svgNS = 'http://www.w3.org/2000/svg';
const batch = 100;
// The host preserves this set while editing the same section. Do not lose
// the current page when an edit, checkbox or an undo remounts the widget.
const expandedPages = new WeakMap<Set<number>, Map<number, number>>();
const names = { heading: '子标题', task: '任务内容', list: '列表项', body: '正文', image: '图片说明' };

/** One path per branch colour. Read all coordinates before touching SVG so
 * input, folding and split-pane resizes cost one layout, even for large trees. */
function connect(chart: HTMLElement, paths: SVGPathElement[]) {
  const box = chart.getBoundingClientRect();
  if (!box.width) return;
  const wires = paths.map(() => '');
  for (const group of chart.querySelectorAll<HTMLElement>('.inkline-mind-kids')) {
    if (group.hidden) continue;
    const parent = group.previousElementSibling!.getBoundingClientRect();
    if (!parent.width) continue;
    const top = (parent.top + parent.bottom) / 2 - box.top;
    const right = parent.right - box.left;
    let stemTop = top;
    for (const item of group.children) {
      const chip = item.firstElementChild!.getBoundingClientRect();
      const x = chip.left - box.left, y = (chip.top + chip.bottom) / 2 - box.top;
      const color = Number((item as HTMLElement).dataset.tone);
      if (x >= right) {
        const mid = (x + right) / 2;
        wires[color] += `M${right} ${top}C${mid} ${top} ${mid} ${y} ${x} ${y}`;
      } else {
        // Continue the stem from the previous joint. Redrawing it from the
        // root once per sibling makes the stroke length quadratic on phones.
        const stem = parent.left - box.left + 12;
        wires[color] += `M${stem} ${stemTop}V${y - 6}Q${stem} ${y} ${x} ${y}`;
        stemTop = y - 6;
      }
    }
  }
  paths.forEach((path, i) => path.setAttribute('d', wires[i]));
}

function content(chip: HTMLElement, node: Branch, ui: SectionUI, root: boolean) {
  if (node.kind === 'block') return chip.append(ui.block(node));
  if (node.kind === 'image') {
    const thumb = ui.image(node);
    if (thumb) {
      thumb.classList.add('inkline-mind-thumb');
      chip.append(thumb);
    }
    // The visible text of an unaliased wikilink is the attachment path.
    const t = node.token;
    if (t?.kind === 'embed' && (t.size || t.start === t.from + 3)) return chip.append(ui.block(node));
  }
  if (node.kind === 'task') {
    const check = ui.check(node);
    chip.append(check);
    if (check.getAttribute('aria-pressed') === 'true') chip.classList.add('inkline-mind-done');
  }
  const split = (node.kind === 'task' || node.kind === 'list') &&
    splitEntry(ui.source, node, ui.separatorFor?.(node) ?? ui.separator);
  if (split) {
    const label = ui.field(split.label, '时间标签');
    label.classList.add('inkline-mind-label');
    chip.classList.add('inkline-mind-dated');
    chip.append(label);
  }
  const span = split ? split.body : { from: node.start, to: node.end };
  chip.append(ui.field(span, root ? '标题' : names[node.kind]));
}

/** The view owns only presentation and fold state. All edits retain the
 * original document ranges and use the section's common undo/IME handling. */
export function drawMind(root: HTMLElement, title: Branch, ui: SectionUI): () => void {
  const doc = root.ownerDocument, win = doc.defaultView!;
  const { folded } = ui;
  function div(cls: string) {
    const el = doc.createElement('div');
    el.className = 'inkline-mind-' + cls;
    return el;
  }
  function button(cls: string) {
    const el = doc.createElement('button');
    el.type = 'button';
    el.className = 'inkline-mind-' + cls;
    return el;
  }
  const bar = div('bar'), all = button('all'), chart = div('tree');
  if (title.kids.length) bar.append(all);
  modeBar(bar, 'map', ui);
  chart.setAttribute('role', 'group');
  chart.setAttribute('aria-label', '章节思维导图');
  const svg = doc.createElementNS(svgNS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'inkline-mind-lines');
  const paths = [0, 1, 2].map(i => {
    const path = doc.createElementNS(svgNS, 'path');
    path.setAttribute('class', 'inkline-mind-tone-' + i);
    svg.append(path);
    return path;
  });
  chart.append(svg);
  const toggles = new Map<HTMLButtonElement, Branch>();
  const more = new WeakMap<HTMLButtonElement, () => void>();
  const pages = expandedPages.get(folded) ?? new Map<number, number>();
  let initial = !expandedPages.has(folded), rendered = 0;
  expandedPages.set(folded, pages);
  function updateAll() {
    const label = folded.size ? '全部展开' : '收起分支';
    if (all.getAttribute('aria-label') === label) return;
    all.setAttribute('aria-label', label);
    setIcon(all, folded.size ? 'chevrons-up-down' : 'chevrons-down-up');
    all.append(label);
  }
  function updateButton(el: HTMLButtonElement, node: Branch) {
    const open = !folded.has(node.from);
    if (el.getAttribute('aria-expanded') === String(open)) return;
    const short = ui.source.slice(node.start, Math.min(node.start + 36, node.end));
    el.setAttribute('aria-label', (open ? '收起' : '展开') + short);
    el.setAttribute('aria-expanded', String(open));
    // Leave mounted fields in place. Clicking a fold button can come before
    // the enclosing widget commits a draft, including an IME composition.
    const branch = el.parentElement!.parentElement!;
    const group = branch.children[1] as HTMLElement | undefined;
    if (group) group.hidden = !open;
    else if (open) branch.append(children(node, node === title ? -1 : Number(branch.dataset.tone)));
  }

  // Materialize only visible branches. Page long sibling lists in place,
  // without rebuilding previously rendered fields or downloading more images.
  function children(parent: Branch, tone: number) {
    const kids = parent.kids;
    const group = div('kids');
    let offset = 0;
    function appendBatch() {
      const stop = Math.min(kids.length, offset ? offset + batch : pages.get(parent.from) ?? batch);
      if (offset) pages.set(parent.from, stop);
      for (; offset < stop; offset++) group.append(limb(kids[offset], tone < 0 ? offset % 3 : tone));
      if (offset === kids.length) return;
      const extra = div('limb'), next = button('more');
      extra.dataset.tone = String(tone < 0 ? offset % 3 : tone);
      next.textContent = '继续显示 · 余 ' + (kids.length - offset) + ' 项';
      extra.append(next);
      group.append(extra);
      more.set(next, () => { extra.remove(); appendBatch(); });
    }
    appendBatch();
    return group;
  }

  function limb(node: Branch, tone: number) {
    const branch = div('limb'), chip = div('chip');
    rendered++;
    branch.dataset.tone = String(tone);
    branch.classList.add('inkline-mind-tone-' + tone);
    chip.classList.add('inkline-mind-' + node.kind);
    content(chip, node, ui, node === title);
    branch.append(chip);
    if (node.kids.length) {
      // Bound the first paint of a chapter with many densely nested sections.
      // The user can open the rest one branch at a time or all at once.
      if (initial && rendered > 2 * batch) folded.add(node.from);
      chip.classList.add('inkline-mind-parent');
      const toggle = button('fold');
      toggle.append(doc.createElement('span'));
      toggles.set(toggle, node);
      chip.append(toggle);
      updateButton(toggle, node);
    }
    return branch;
  }

  let frame = 0;
  function schedule() {
    if (frame) return;
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      connect(chart, paths);
    });
  }
  function changed() {
    updateAll();
    schedule();
    ui.measure();
  }
  function toggleBranch(e: MouseEvent) {
    const el = (e.target as Element).closest('button');
    if (!el) return;
    const node = toggles.get(el), append = more.get(el);
    if (append) append();
    else if (node) {
      if (!folded.delete(node.from)) folded.add(node.from);
      updateButton(el, node);
    } else return;
    changed();
  }

  all.onclick = () => {
    if (folded.size) folded.clear();
    else {
      for (const n of title.kids) if (n.kids.length) folded.add(n.from);
      if (!folded.size) folded.add(title.from);
    }
    for (const [button, node] of toggles) updateButton(button, node);
    changed();
  };
  chart.append(limb(title, 1));
  initial = false;
  updateAll();
  root.append(bar, chart);
  chart.addEventListener('click', toggleBranch);
  // An edited heading can change its width without changing the outer box.
  chart.addEventListener('input', schedule);
  const watcher = new win.ResizeObserver(() => {
    schedule();
    ui.measure();
  });
  watcher.observe(chart);
  return () => {
    watcher.disconnect();
    toggles.clear();
    if (frame) win.cancelAnimationFrame(frame);
    chart.removeEventListener('input', schedule);
    chart.removeEventListener('click', toggleBranch);
    all.onclick = null;
  };
}
