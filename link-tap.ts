type Point = { clientX: number; clientY: number };
type Link = { from: number; show: () => void };
type Tap = Point & {
  target: HTMLElement;
  from: number;
  pointer?: number;
  finger?: number;
  cancelled: boolean;
};
const moved = (a: Point, b: Point) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) > 7;

/**
 * Obsidian can follow a link on touchend or mouseup before the editor sees
 * click. Own the single-finger link gesture at window capture, but let the
 * browser handle panning and pinch zoom. Only the release cancels touch defaults.
 */
export function bindLinkTaps(
  win: Window & typeof globalThis,
  content: HTMLElement,
  signal: AbortSignal,
  mobile: boolean,
  resolve: (target: HTMLElement, point: Point) => Link | undefined,
  dismiss: () => void,
) {
  let tap: Tap | undefined;
  let recent: (Point & { target: HTMLElement; until: number }) | undefined;
  const capture = { capture: true, signal, passive: false };
  const passive = { ...capture, passive: true };
  const owns = (target: EventTarget | null): target is HTMLElement =>
    target instanceof win.HTMLElement &&
    content.contains(target) &&
    target.closest('.cm-editor') === content.closest('.cm-editor');
  const consume = (e: Event) => {
    if (e.cancelable) e.preventDefault();
    e.stopImmediatePropagation();
  };
  function start(e: PointerEvent | TouchEvent) {
    const pointer = 'pointerId' in e;
    if (pointer && e.pointerType !== 'touch' && e.pointerType !== 'pen') {
      // A real mouse has its own pointerdown. Compatibility mouse events do not.
      if (e.isPrimary) recent = undefined;
      return;
    }
    if (pointer ? !e.isPrimary : e.touches.length !== 1) {
      if (tap) tap.cancelled = true;
      return;
    }
    if (!owns(e.target) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (pointer && e.button !== 0))
      return;
    const point = pointer ? e : e.touches[0];
    const link = resolve(e.target, point);
    if (!link) return;
    recent = undefined;
    if (!pointer && tap?.pointer !== undefined && tap.from === link.from) {
      // Android dispatches both pointer and touch events for the same finger.
      tap.finger = e.touches[0].identifier;
    } else {
      dismiss();
      tap = {
        target: e.target,
        from: link.from,
        clientX: point.clientX,
        clientY: point.clientY,
        pointer: pointer ? e.pointerId : undefined,
        finger: pointer ? undefined : e.touches[0].identifier,
        cancelled: false,
      };
    }
    if (pointer) consume(e);
    else e.stopImmediatePropagation();
  }
  function track(e: PointerEvent | TouchEvent) {
    if (!tap) return;
    const pointer = 'pointerId' in e;
    if (pointer && tap.pointer !== e.pointerId) return;
    const point = pointer ? e : Array.from(e.changedTouches).find((t) => t.identifier === tap?.finger);
    if (!point) return;
    if (moved(tap, point) || e.type.endsWith('cancel')) tap.cancelled = true;
    if (e.type.endsWith('move')) return;
    if (!tap.cancelled || !pointer) consume(e);
    // When TouchEvents are present, finish only on touchend. A pointercancel
    // while scrolling still needs to swallow the matching touchend.
    if (pointer && tap.finger !== undefined) return;
    const press = tap;
    tap = undefined;
    recent = {
      target: press.target,
      clientX: point.clientX,
      clientY: point.clientY,
      until: win.performance.now() + 650,
    };
    if (press.cancelled || !owns(press.target)) return;
    const link = resolve(press.target, press);
    if (link?.from === press.from) link.show();
  }
  function mouse(e: MouseEvent) {
    if (!owns(e.target) || e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    // WebViews can deliver a delayed mouse sequence after the toolbar appears.
    // Never swallow a subsequent tap on another link or the toolbar's Open button.
    if (recent && win.performance.now() < recent.until && (e.target === recent.target || !moved(recent, e))) {
      consume(e);
      return;
    }
    if (!mobile) return;
    const link = resolve(e.target, e);
    if (!link) return;
    consume(e);
    if (e.type === 'click') {
      dismiss();
      link.show();
    }
  }
  win.addEventListener('pointerdown', start, capture);
  win.addEventListener('touchstart', start, passive);
  for (const k of ['pointermove', 'touchmove'] as const) win.addEventListener(k, track, passive);
  for (const k of ['pointerup', 'pointercancel', 'touchend', 'touchcancel'] as const)
    win.addEventListener(k, track, capture);
  for (const k of ['mousedown', 'mouseup', 'click'] as const) win.addEventListener(k, mouse, capture);
  return () => {
    tap = undefined;
    recent = undefined;
  };
}
