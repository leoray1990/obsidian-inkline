import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindLinkTaps } from './link-tap';

// Run the same event handlers as the plugin, with the host observing events
// after the plugin at the same capture root. No browser or vault is needed.
class Surface {
  constructor(
    readonly from = -1,
    readonly outside = false,
  ) {}
  contains(node: Surface) {
    return !node.outside;
  }
  closest() {
    return null;
  }
}
function setup(mobile = true) {
  const win = Object.assign(new EventTarget(), { HTMLElement: Surface, performance });
  const controller = new AbortController();
  const opened: number[] = [];
  const host: string[] = [];
  const reset = bindLinkTaps(
    win as unknown as Window & typeof globalThis,
    new Surface() as unknown as HTMLElement,
    controller.signal,
    mobile,
    (target) => {
      const { from } = target as unknown as Surface;
      if (from >= 0) return { from, show: () => opened.push(from) };
    },
    () => {},
  );
  const types = [
    'pointerdown',
    'pointerup',
    'pointercancel',
    'touchstart',
    'touchend',
    'mousedown',
    'mouseup',
    'click',
  ];
  for (const type of types) win.addEventListener(type, () => host.push(type), { capture: true });
  function send(target: Surface, type: string, extra: Record<string, unknown> = {}) {
    const event = new Event(type, { cancelable: true });
    Object.defineProperty(event, 'target', { value: target });
    const point = { identifier: 7, clientX: 20, clientY: 40 };
    Object.assign(
      event,
      point,
      { button: 0 },
      type.startsWith('pointer') ? { isPrimary: true, pointerType: 'touch', pointerId: 2 } : {},
      type.startsWith('touch')
        ? { touches: type === 'touchend' ? [] : [point], changedTouches: [point] }
        : {},
      extra,
    );
    win.dispatchEvent(event);
    return event;
  }
  return { send, host, opened, reset, controller };
}
test('Android tap owns touchend and delayed compatibility mouse events, once per link', () => {
  const { send, host, opened } = setup();
  for (const link of [new Surface(0), new Surface(42)]) {
    send(link, 'pointerdown');
    assert.equal(send(link, 'touchstart').defaultPrevented, false);
    send(link, 'pointerup');
    assert.equal(send(link, 'touchend').defaultPrevented, true);
    for (const kind of ['mousedown', 'mouseup', 'click'])
      assert.equal(send(link, kind).defaultPrevented, true);
  }
  assert.deepEqual(opened, [0, 42]);
  assert.deepEqual(host, []);
  send(new Surface(9, true), 'click'); // The explicit Open button is outside the editor.
  assert.deepEqual(host, ['click']);
});
test('scroll cancellation cannot open a menu or follow the link on release', () => {
  const { send, host, opened } = setup();
  const link = new Surface(8);
  send(link, 'pointerdown');
  send(link, 'touchstart');
  assert.equal(send(link, 'pointermove', { clientY: 85 }).defaultPrevented, false);
  send(link, 'pointercancel');
  send(link, 'touchend');
  assert.deepEqual(opened, []);
  assert.ok(!host.includes('touchend'));
  send(link, 'touchstart');
  send(link, 'touchmove', { changedTouches: [{ identifier: 7, clientX: 20, clientY: 70 }] });
  send(link, 'touchend');
  assert.deepEqual(opened, []);
});
test('TouchEvents, pointer-only pens and mobile click-only activation all work', () => {
  const { send, host, opened } = setup();
  const link = new Surface(12);
  send(link, 'touchstart');
  send(link, 'touchend');
  send(link, 'pointerdown', { pointerType: 'pen' });
  send(link, 'pointerup', { pointerType: 'pen' });
  for (const kind of ['mousedown', 'mouseup', 'click']) send(new Surface(88), kind, { clientX: 120 });
  assert.deepEqual(opened, [12, 12, 88]);
  assert.deepEqual(host, []);
});
test('plain text, desktop mouse, modifiers, cancelled state and teardown stay independent', () => {
  const { send, host, opened, reset, controller } = setup(false);
  const link = new Surface(4);
  send(new Surface(), 'touchstart');
  send(link, 'pointerdown', { pointerType: 'mouse' });
  send(link, 'click', { ctrlKey: true });
  send(link, 'touchstart');
  reset();
  send(link, 'touchend');
  controller.abort();
  send(link, 'pointerdown');
  assert.deepEqual(host, ['touchstart', 'pointerdown', 'click', 'touchend', 'pointerdown']);
  assert.deepEqual(opened, []);
});
