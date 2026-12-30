import { Notice, setIcon } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import type { Edit } from './model';
import type { Field, Popup, Tool } from './popup';
import {
  altText, captionText, labelEdit, layoutEdit, orderEdit, type Group, type Layout,
} from './layout-model';
import { paired, PhotoWidths, pictureNodes, ratioLimit, widthsChanged, type Ratio } from './layout-view';

export type PhotoResult = { group: Group; pick: number; write?: boolean };
type Commit = (edits: Edit[], result: PhotoResult) => void;
type Place = () => void;

function tool(label: string, icon: string, run: () => void, active?: boolean): Tool {
  return {
    label, icon, active, text: label === '更多' ? undefined : label,
    run: () => {
      try { run(); }
      catch (e) { new Notice(e instanceof Error ? e.message : '请重新选择图片。'); }
    },
  };
}

function control(root: HTMLElement, cls: string, label: string, icon = '') {
  const b = root.ownerDocument.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.setAttribute('aria-label', label);
  if (icon) setIcon(b, icon);
  root.appendChild(b);
  return b;
}

/** Reuse only already rendered image sources. Never parse user-supplied HTML
 * or open a link from a thumbnail, even for a custom attachment provider. */
function thumbnail(parent: HTMLElement, node: HTMLElement | undefined, alt: string) {
  const img = node?.querySelector('img');
  if (img?.currentSrc || img?.src) {
    const copy = parent.ownerDocument.createElement('img');
    copy.className = 'inkline-thumb';
    copy.alt = alt;
    copy.src = img.currentSrc || img.src;
    parent.appendChild(copy);
  }
}

function position(button: HTMLElement, x: number, y: number, clip: DOMRect) {
  button.hidden = x < clip.left || x > clip.right || y < clip.top || y > clip.bottom;
  button.style.left = x + 'px';
  button.style.top = y + 'px';
}

/** Capture only the two explicit handles. A touch anywhere else remains
 * available to scrolling, selection, and the native bottom-right corner. */
function gesture(
  button: HTMLButtonElement,
  start: (e: PointerEvent) => { move: (e: PointerEvent) => void; end: (cancel: boolean) => void },
  tap: () => void,
) {
  let drag: ReturnType<typeof start> | undefined;
  let first: PointerEvent | undefined;
  let ignoreClick = false;
  const stop = (cancel: boolean) => {
    const current = drag;
    first = undefined;
    drag = undefined;
    current?.end(cancel);
  };
  button.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0) return;
    e.stopPropagation();
    first = e;
    ignoreClick = false;
    if (button.ownerDocument.defaultView?.PointerEvent && button.hasPointerCapture(e.pointerId) === false) {
      try { button.setPointerCapture(e.pointerId); } catch { /* Detached during a redraw. */ }
    }
  };
  button.onpointermove = e => {
    if (!first || e.pointerId !== first.pointerId) return;
    if (!drag) {
      if (Math.hypot(e.clientX - first.clientX, e.clientY - first.clientY) < 4) return;
      drag = start(first);
      ignoreClick = true;
    }
    drag.move(e);
  };
  button.onpointerup = e => {
    if (e.pointerId === first?.pointerId) stop(false);
  };
  button.onpointercancel = button.onlostpointercapture = e => {
    if (e.pointerId === first?.pointerId) stop(true);
  };
  button.onclick = e => {
    e.stopPropagation();
    if (!ignoreClick || e.detail === 0) tap();
    ignoreClick = false;
  };
  return () => stop(true);
}

export function photoTools(
  pop: Popup, view: EditorView, widths: PhotoWidths, path: string, source: string,
  g: Group, pick: number, commit: Commit, more: () => void, copy: Tool,
) {
  const doc = view.dom.ownerDocument;
  const win = doc.defaultView!;
  const original = view.state.doc;
  const images = g.images, t = images[pick], count = images.length;
  const nodes = pictureNodes(view, images);
  const name = (i: number) => altText(source, images[i]) ||
    (images[i].target?.startsWith('data:') ? '' : images[i].target?.split(/[/?#]/).pop()) || '图片 ' + (i + 1);
  const order = () => images.map((_, i) => i);
  const reorder = (indices: number[], selected = pick) => {
    commit(orderEdit(source, g, indices), { group: g, pick: indices.indexOf(selected) });
  };

  function sort() {
    const indices = order();
    pop.form('调整图片顺序', [], () => reorder(indices), {
      content(body) {
        const list = doc.createElement('div');
        body.appendChild(list);
        function render() {
          list.replaceChildren();
          indices.forEach((id, i) => {
            const row = doc.createElement('div');
            row.className = 'inkline-order';
            list.appendChild(row);
            thumbnail(row, nodes[id], name(id));
            const text = doc.createElement('span');
            text.textContent = (i + 1) + '　' + name(id);
            row.appendChild(text);
            for (const d of [-1, 1]) {
              const target = i + d;
              const key = d < 0 ? 'up' : 'down';
              const b = control(row, 'inkline-tool inkline-order-' + key,
                (d < 0 ? '上移' : '下移') + '第 ' + (i + 1) + ' 张', 'arrow-' + key);
              b.disabled = target < 0 || target >= count;
              b.onclick = () => {
                [indices[i], indices[target]] = [indices[target], indices[i]];
                const top = body.scrollTop;
                render();
                body.scrollTop = top;
                const moved = list.children[target];
                const focus = moved.querySelector<HTMLButtonElement>('.inkline-order-' + key + ':enabled')
                  ?? moved.querySelector<HTMLButtonElement>('button:enabled');
                focus?.focus({ preventScroll: true });
                moved.scrollIntoView({ block: 'nearest' });
              };
            }
          });
        }
        render();
      },
    });
  }

  function edit() {
    const sizedWiki = t.kind === 'embed' && t.size;
    const alt = altText(source, t);
    const fields: Field[] = sizedWiki ? [] : [
      { key: 'alt', label: t.kind === 'image' ? '这张图的替代文字' : '这张图的别名', value: alt, type: 'wrap' },
    ];
    fields.push({ key: 'caption', label: count > 1 ? '整组图注' : '图注', value: captionText(source, g), type: 'wrap' });
    pop.form('编辑图片', fields, v => commit(labelEdit(source, g, pick, v.alt ?? alt, v.caption), { group: g, pick }), {
      hint: sizedWiki ? '带尺寸的双链图片会保留原尺寸，可在这里编辑图注。' : undefined,
      content(body) {
        const row = doc.createElement('div');
        row.className = 'inkline-order';
        thumbnail(row, nodes[pick], name(pick));
        const text = doc.createElement('span');
        text.textContent = name(pick);
        row.appendChild(text);
        body.appendChild(row);
      },
    });
  }

  function preview() {
    pop.form('兼容性预览', [], () => {}, {
      confirm: '关闭',
      content(body) {
        const tabs = doc.createElement('div');
        tabs.className = 'inkline-preview-tabs';
        const fallback = control(tabs, 'inkline-tool', '无插件');
        const md = control(tabs, 'inkline-tool', 'Markdown');
        fallback.textContent = '无插件';
        md.textContent = 'Markdown';
        const pane = doc.createElement('div');
        pane.className = 'inkline-portable';
        body.append(tabs, pane);
        const show = (raw: boolean) => {
          fallback.setAttribute('aria-pressed', String(!raw));
          md.setAttribute('aria-pressed', String(raw));
          pane.replaceChildren();
          if (raw) {
            const pre = doc.createElement('pre');
            pre.textContent = source.slice(g.from, g.to);
            pane.appendChild(pre);
          } else {
            const parts = images.map((img, i) => ({ from: img.from, i }));
            if (g.body) parts.push({ from: g.body.from, i: -1 });
            for (const part of parts.sort((a, b) => a.from - b.from)) {
              const p = doc.createElement('p');
              if (part.i < 0 && g.body) p.textContent = source.slice(g.body.from, g.body.to);
              else {
                thumbnail(p, nodes[part.i], name(part.i));
                if (!p.hasChildNodes()) p.textContent = name(part.i);
              }
              pane.appendChild(p);
            }
            const caption = doc.createElement('em');
            caption.textContent = captionText(source, g);
            pane.appendChild(caption);
          }
        };
        fallback.onclick = () => show(false);
        md.onclick = () => show(true);
        show(false);
      },
      hint: '模拟普通阅读器的内容顺序，实际换行和宽度随阅读器变化。',
    });
  }

  function setRatio(kind: Ratio, n: number) {
    if (!view.dom.isConnected || view.state.doc !== original) return;
    widths.set(path, g, kind, n);
    view.dispatch({ effects: widthsChanged.of(null) });
  }
  function slider(kind: Ratio) {
    let n = widths.read(path, g)[kind];
    const title = kind === 'lead' ? '主图宽度' : '左图宽度';
    pop.form(title, [], () => setRatio(kind, n), {
      content(body) {
        const row = doc.createElement('label');
        row.className = 'inkline-field';
        const input = doc.createElement('input');
        const output = doc.createElement('output');
        input.type = 'range';
        input.min = '30';
        input.max = kind === 'lead' ? '60' : '70';
        input.value = String(n);
        input.className = 'inkline-ratio';
        input.oninput = () => { n = input.valueAsNumber; output.textContent = n + '%'; };
        output.textContent = n + '%';
        row.append(title + '　', output, input);
        body.appendChild(row);
        const reset = control(body, 'inkline-tool', '恢复默认宽度');
        reset.textContent = kind === 'lead' ? '恢复默认宽度' : '两图等宽';
        reset.onclick = () => {
          n = kind === 'lead' ? 45 : 50;
          input.value = String(n);
          output.textContent = n + '%';
        };
      },
      hint: '仅调整这台设备的预览宽度，原图和 Markdown 保持不变。',
    });
  }

  const layout = (label: string, icon: string, value: Layout) =>
    tool(label, icon, () => {
      if (value === g.layout || (value === 'stack' && g.layout === 'single')) return;
      const write = (value === 'left' || value === 'right') && (!g.body || g.body.from === g.body.to);
      commit(layoutEdit(source, g, value), { group: g, pick, write });
    }, value === g.layout || (value === 'stack' && g.layout === 'single'));

  function show() {
    const tools: (Tool | null)[] = [
      layout('左图', 'panel-left', 'left'),
      layout('右图', 'panel-right', 'right'),
    ];
    if (count > 1) tools.push(layout('并排', 'columns-3', 'row'));
    tools.push(layout('分行', 'rows-3', 'stack'), null);
    if (count > 1) tools.push(tool('排序', 'arrow-up-down', sort));
    tools.push(tool('编辑', 'pencil', edit), copy, tool('更多', 'ellipsis', () => pop.tools([
      { label: '返回排版', icon: 'chevron-left', run: show },
      tool('兼容性预览', 'book-open', preview),
      tool('原图操作', 'image', more),
    ])));
    pop.tools(tools);
    pop.attach(root => {
      root.classList.add('inkline-photo-bar');
      const clean: Place[] = [], positions: ((clip: DOMRect) => void)[] = [];
      const place = () => {
        const clip = view.scrollDOM.getBoundingClientRect();
        for (const fn of positions) fn(clip);
      };

      if (count > 1) {
        const current = nodes[pick];
        if (current) {
          const grip = control(root, 'inkline-photo-grip', '拖动图片换位或打开排序', 'grip-vertical');
          positions.push(clip => {
            const rect = current.getBoundingClientRect();
            position(grip, rect.left + 23, rect.top + 23, clip);
          });
          clean.push(gesture(grip, () => {
            let target = -1;
            const highlight = (i: number) => {
              nodes[target]?.classList.remove('inkline-destination');
              target = i;
              nodes[target]?.classList.add('inkline-destination');
            };
            current.classList.add('inkline-lifting');
            return {
              move(e) {
                const el = doc.elementFromPoint(e.clientX, e.clientY);
                const i = el ? nodes.findIndex(node => node?.contains(el)) : -1;
                if (i !== target) highlight(i === pick ? -1 : i);
              },
              end(cancel) {
                const i = target;
                highlight(-1);
                current.classList.remove('inkline-lifting');
                if (!cancel && i >= 0) {
                  const swap = order();
                  [swap[pick], swap[i]] = [swap[i], swap[pick]];
                  reorder(swap);
                }
              },
            };
          }, sort));
        }
      }

      function divider(kind: Ratio, node: HTMLElement | undefined) {
        const line = node?.closest<HTMLElement>('.inkline-photo-line');
        if (!line || !node || (kind === 'pair' && !line.classList.contains('inkline-pair'))) return;
        const b = control(root, 'inkline-photo-divider', kind === 'pair' ? '调整两图比例' : '调整主图宽度');
        const output = doc.createElement('output');
        output.hidden = true;
        b.appendChild(output);
        const right = kind === 'lead' && g.layout === 'right';
        positions.push(clip => {
          const box = node.getBoundingClientRect();
          const x = kind === 'pair' ? box.right + 5 : right ? box.left : box.right;
          position(b, x, box.top + box.height / 2, clip);
        });
        b.onkeydown = e => {
          if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
          e.preventDefault();
          e.stopPropagation();
          const n = widths.read(path, g)[kind] + ((e.key === 'ArrowRight') !== right ? 5 : -5);
          setRatio(kind, n);
          place();
        };
        clean.push(gesture(b, first => {
          const width = Math.max(1, line.getBoundingClientRect().width);
          const initial = widths.read(path, g)[kind];
          let n = initial, frame = 0, shown = 0;
          const prop = '--inkline-live-' + kind;
          // CodeMirror restores a line's attributes during redraw. Apply the
          // preview in the style cascade without changing the editable DOM.
          const effect = new win.KeyframeEffect(line, [], { fill: 'both' });
          const preview = new win.Animation(effect);
          preview.currentTime = 0;
          return {
            move(e) {
              const delta = (e.clientX - first.clientX) * 100 / width;
              n = ratioLimit(kind, initial + (right ? -delta : delta));
              if (Math.abs(n - 50) <= 1) n = 50;
              if (frame || n === shown) return;
              frame = win.requestAnimationFrame(() => {
                frame = 0;
                shown = n;
                effect.setKeyframes({ [prop]: n + '%' });
                output.hidden = false;
                output.textContent = n + '%';
                // ResizeObserver follows the new geometry before paint,
                // without a forced layout after every pointer update.
                if (!observer) place();
              });
            },
            end(cancel) {
              win.cancelAnimationFrame(frame);
              output.hidden = true;
              try {
                if (!cancel && n !== initial) setRatio(kind, n);
              } finally {
                preview.cancel();
              }
              place();
            },
          };
        }, () => slider(kind)));
      }
      if (paired(g)) divider('lead', nodes[0]);
      const start = paired(g) ? 1 : 0;
      if (count - start === 2) divider('pair', nodes[start]);
      const observer = win.ResizeObserver ? new win.ResizeObserver(place) : undefined;
      for (const n of nodes) if (n) observer?.observe(n);
      return {
        place,
        dispose() {
          observer?.disconnect();
          for (const stop of clean) stop();
        },
      };
    });
  }
  show();
}
