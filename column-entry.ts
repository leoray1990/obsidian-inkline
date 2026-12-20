import type { Range } from '@codemirror/state';
import { Decoration, WidgetType, type EditorView } from '@codemirror/view';
import { setIcon } from 'obsidian';
import type { Token } from './model';
import type { ColumnOption } from './column-model';
import type { ColumnRequest } from './column-actions';

export const gripSelector = 'button.inkline-heading-grip';

class HeadingGrip extends WidgetType {
  constructor(private readonly at: number) { super(); }
  eq(other: HeadingGrip) { return this.at === other.at; }
  toDOM(view: EditorView) {
    const button = view.dom.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = 'inkline-heading-grip';
    button.dataset.heading = String(this.at);
    button.setAttribute('aria-label', '设置同级标题分栏');
    button.setAttribute('aria-haspopup', 'true');
    button.title = '设置分栏或拖到相邻标题';
    setIcon(button, 'grip-vertical');
    return button;
  }
}

/** Piggyback on the existing sorted token pass. At most six pending headings.
 * Only make handles for plausible siblings; recheck real ancestry on demand.
 * CodeMirror mounts the buttons only for lines inside its visible viewport. */
export function headingGrips(marks: Range<Decoration>[]) {
  const stack: { level: number; at: number; placed: boolean }[] = [];
  const place = (at: number) => marks.push(Decoration.widget({
    widget: new HeadingGrip(at), side: -1,
  }).range(at));
  return (heading: Token) => {
    const level = heading.level!;
    while (stack.length && stack[stack.length - 1].level > level) stack.pop();
    const prev = stack[stack.length - 1];
    const sibling = prev?.level === level;
    if (sibling) {
      stack.pop();
      if (!prev.placed) place(prev.at);
      place(heading.from);
    }
    stack.push({ level, at: heading.from, placed: sibling });
  };
}

interface Target {
  option: ColumnOption;
  elements: HTMLElement[];
  rect: DOMRect;
}

/** Resolve at most four endpoints, and only on a real drag. Hit boxes are
 * frozen for the gesture so a move never forces synchronous remeasurement. */
export function gripDrag(view: EditorView, grip: HTMLElement, down: PointerEvent,
  choices: () => ColumnOption[], apply: (request: ColumnRequest) => void) {
  const win = grip.ownerDocument.defaultView!;
  const abort = new win.AbortController(), { signal } = abort;
  const id = down.pointerId, doc = view.state.doc, pos = Number(grip.dataset.heading);
  let targets: Target[] | undefined, active: Target | undefined;
  let stop = false;
  const container = view.contentDOM;
  const line = (offset: number) => container
    .querySelector<HTMLElement>(gripSelector + '[data-heading="' + offset + '"]')?.closest<HTMLElement>('.cm-line');
  const resolve = () => {
    const result: Target[] = [];
    for (const option of choices()) {
      const list = option.members;
      const first = list[0].token!.from, last = list[list.length - 1].token!.from;
      if (pos !== first && pos !== last) continue;
      const end = line(pos === first ? last : first);
      if (!end) continue;
      const elements = list.map(n => line(n.token!.from)).filter((el): el is HTMLElement => !!el);
      result.push({ option, elements, rect: end.getBoundingClientRect() });
    }
    return result;
  };
  const highlight = (next?: Target) => {
    if (next === active) return;
    active?.elements.forEach(el => el.classList.remove('inkline-drop-heading'));
    next?.elements.forEach(el => el.classList.add('inkline-drop-heading'));
    active = next;
  };
  function move(e: PointerEvent) {
    if (e.pointerId !== id) return;
    if (!targets && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 6) return;
    targets ??= resolve();
    highlight(targets.find(({ rect: b }) => e.clientX >= b.left - 8 && e.clientX <= b.right + 8 &&
      e.clientY >= b.top - 5 && e.clientY <= b.bottom + 5));
  }
  function finish(commit = false) {
    if (stop) return;
    stop = true;
    abort.abort();
    if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id);
    const request = active?.option;
    if (targets) grip.dataset.suppress = 'true';
    highlight();
    if (commit && request && view.state.doc === doc && grip.isConnected)
      apply({ start: request.start, count: request.members.length === 3 ? 3 : 2 });
  }
  delete grip.dataset.suppress;
  grip.setPointerCapture(id);
  grip.addEventListener('pointermove', move, { passive: true, signal });
  grip.addEventListener('pointerup', e => { if (e.pointerId === id) { move(e); finish(true); } }, { signal });
  const cancel = () => finish();
  for (const name of ['pointercancel', 'lostpointercapture']) grip.addEventListener(name, cancel, { signal });
  win.addEventListener('keydown', e => { if (e.key === 'Escape') cancel(); }, { capture: true, signal });
  win.addEventListener('blur', cancel, { signal });
  win.addEventListener('resize', cancel, { signal });
  view.scrollDOM.addEventListener('scroll', cancel, { passive: true, signal });
  return cancel;
}
