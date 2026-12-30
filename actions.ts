import { App, finishRenderMath, loadMermaid, Notice, Platform, renderMath } from 'obsidian';
import { Edit, Kind, looks, names, Span, Token, blocks } from './model';
import { addLink, batchTable, bodyText, calloutText, format, update } from './edits';
import { tableGrid, tableText, type TableFormat } from './table-copy';
import { Snapshot, colors, linkKinds } from './display';
import { Popup, Tool, Field, type CopyGroup } from './popup';
import { NotePicker } from './note-picker';
import { imagePath, linkMarkdown, linkTitle, openTarget } from './link-target';
import { copyImage } from './image-copy';
import { parse } from './parser';
import { ChangeSet } from '@codemirror/state';

type Values = Record<string, string>;
type Button = Tool | null;
export interface Target extends Snapshot {
  app: App;
  path: string;
  range: Span;
  hit: Token[];
  cell?: { row: number; col: number };
  cells?: import('./model').Cell[];
  photo?: (t: Token, more: () => void, copy: Tool) => boolean;
  image?: (t: Token) => HTMLImageElement | undefined;
  views?: (token: Token) => Tool[];
  commit: (edits: Edit[], retain?: boolean) => void;
  win: Window;
}
function input(
  key: string,
  label: string,
  value: string,
  type: Field['type'] = 'text',
  required = false,
): Field {
  return { key, label, value, type, required };
}
function options(key: string, label: string, value: string, values: string[]): Field {
  return { key, label, value, type: 'select', options: values };
}
function button(label: string, icon: string, run: () => unknown, show = false, active?: boolean): Tool {
  return {
    label,
    icon,
    active,
    text: show ? label : undefined,
    run: () => {
      try {
        run();
      } catch (e) {
        new Notice(e instanceof Error ? e.message : '操作未完成');
      }
    },
  };
}
function word(text: string, run: () => unknown, active?: boolean) {
  return button(text, '', run, true, active);
}
function mathPreview(raw: string, display: boolean) {
  const result = renderMath(raw, display);
  if (result.matches('.math-error,merror') || result.querySelector('merror,[data-mjx-error],.math-error'))
    throw Error('公式无法解析，请检查表达式。');
  void finishRenderMath();
  return result;
}

/** One presenter owns a snapshot. Never read a different note or a later selection on submit. */
export function actions(pop: Popup, c: Target, initial?: 'link' | 'style') {
  const { source, tokens, range, hit } = c;
  const chosen = range.from !== range.to;
  const style = hit.find((t) => looks.includes(t.kind));
  const link = hit.find((t) => linkKinds.includes(t.kind));
  const parent = hit.find((t) => blocks.includes(t.kind));
  const object =
    link ||
    hit.find((t) => !looks.includes(t.kind) && !blocks.includes(t.kind) && t.kind !== 'escape') ||
    style ||
    parent;
  const mobile = Platform.isMobile || c.win.innerWidth < 490;
  const doEdit = (t: Token, action: string, v?: Values, retain = false) =>
    c.commit(update(source, tokens, t, action, v), retain);
  const confirm = (title: string, hint: string, run: () => void, label = '确认移除') =>
    pop.form(title, [], run, { hint, confirm: label, danger: true });
  const copy = (value: string | (() => string), label = '复制', icon = 'copy') =>
    button(label, icon, () => {
      const clipboard = c.win.navigator.clipboard;
      const text = typeof value === 'function' ? value() : value;
      const done = () => {
        pop.close();
        new Notice('已复制');
      };
      if (clipboard?.writeText) {
        void clipboard.writeText(text).then(done, () => new Notice('无法访问剪贴板'));
        return;
      }
      // Older WebViews may only expose the synchronous copy event. Supply
      // plain text directly without focusing a textarea or changing selection.
      const doc = c.win.document;
      let copied = false;
      const supply = (event: ClipboardEvent) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.clipboardData) return;
        event.clipboardData.setData('text/plain', text);
        copied = true;
      };
      doc.addEventListener('copy', supply, true);
      try {
        if (doc.execCommand?.('copy') && copied) return done();
      } finally {
        doc.removeEventListener('copy', supply, true);
      }
      throw Error('当前设备未开放剪贴板。');
    });
  function open(t: Token) {
    void openTarget(c.app, c.path, t, c.win).then(
      () => pop.close(),
      error => new Notice(error instanceof Error ? error.message : '无法打开该文件。'),
    );
  }
  function linkCopy(t: Token) {
    const target = t.target || '';
    const title = linkTitle(source, tokens, t);
    const address = copy(target, '复制链接', 'link');
    if (!title) return { ...address, icon: 'copy' };
    return button('复制链接或标题', 'copy', () => pop.tools([
      copy(title, '复制标题', 'type'),
      address,
      copy(() => linkMarkdown(c.app, c.path, source, t, title), '复制链接＋标题（MD）', 'file-code'),
      button('返回', 'chevron-left', () => specific(t)),
    ], '复制链接'));
  }
  function imageCopy(t: Token, extra: boolean) {
    let writing = false;
    const pixels = button('复制图片', 'image', () => {
      if (writing) return;
      writing = true;
      void copyImage(c.app, c.path, t, c.win, c.image?.(t)).then(
        () => { pop.close(); new Notice('图片已复制'); },
        error => new Notice(error instanceof Error ? error.message : '图片复制失败。'),
      ).finally(() => { writing = false; });
    });
    return button('图片复制选项', 'copy', () => {
      const options = [pixels];
      if (/^(?:https?:)?\/\//i.test(t.target || '')) {
        options.push(copy(t.target!, '复制图片地址', 'link'));
      } else if (!/^data:/i.test(t.target || '')) {
        options.push(
          copy(() => imagePath(c.app, c.path, t, 'relative'), '复制相对路径', 'folder'),
          copy(() => imagePath(c.app, c.path, t, 'absolute'), '复制绝对路径', 'hard-drive'),
        );
      }
      options.push(
        copy(() => source.slice(t.from, t.to), '复制完整 Markdown', 'file-code'),
        button('返回', 'chevron-left', () => specific(t, extra)),
      );
      pop.tools(options, '复制图片');
    });
  }
  function add() {
    let r = range;
    if (!chosen && style) r = { from: style.start, to: style.end };
    const value = source.slice(r.from, r.to);
    const picker = new NotePicker(c.app, c.path);
    pop.form(
      '添加链接',
      [
        input('text', '显示文字', value, 'wrap'),
        { ...input('target', '链接目标', '', 'wrap', true), placeholder: '输入笔记名、路径或网址' },
      ],
      (v) => c.commit(addLink(source, r, picker.values(v.target, v.text))),
      { setup: body => picker.mount(body) },
    );
  }
  function appearance() {
    const controls: Button[] = [];
    const toggle = (k: Kind, icon: string) =>
      button(
        names[k],
        icon,
        () => c.commit(format(source, tokens, range, k), true),
        false,
        hit.some((h) => h.kind === k),
      );
    const hue = hit.find((t) => t.kind === 'highlight');
    const swatches = () =>
      pop.tools([
        button('返回', 'chevron-left', appearance),
        ...colors.map(([label, emoji, color]) => ({
          ...button(
            label + '高亮',
            '',
            () => c.commit(format(source, tokens, range, 'highlight', emoji), true),
            false,
            !!hue && (hue.color || '') === emoji,
          ),
          color,
        })),
      ]);
    const join = link
      ? button('链接设置', 'link', () => specific(link), false, true)
      : button('添加链接', 'link', add);
    const more: Button[] = [toggle('underline', 'underline'), toggle('code', 'code'), join];
    if (parent) more.push(button(names[parent.kind] + '设置', 'pilcrow', () => specific(parent)));
    const moreBtn = button('更多样式', 'ellipsis', () =>
      pop.tools([button('返回', 'chevron-left', appearance), ...more]),
    );
    const marker = toggle('highlight', 'highlighter');
    marker.color = colors.find((v) => v[1] === (hue?.color || ''))?.[2];
    controls.push(
      toggle('bold', 'bold'),
      toggle('italic', 'italic'),
      toggle('strike', 'strikethrough'),
      marker,
      button('高亮颜色', 'chevron-down', swatches),
      null,
    );
    if (mobile) controls.push(moreBtn);
    else controls.push(toggle('code', 'code'), join, moreBtn, null);
    controls.push(
      button(
        '清除格式',
        'remove-formatting',
        () => c.commit(format(source, tokens, range, 'clear')),
        !mobile,
      ),
    );
    pop.tools(controls);
  }
  function linkPanel(t: Token) {
    const embed = t.kind === 'embed' || t.kind === 'image';
    const wiki = t.kind === 'wiki' || t.kind === 'embed';
    const pdf = embed && /\.pdf(?:#|$)/i.test(t.target || '');
    const target = t.target || bodyText(source, t);
    const shown = bodyText(source, t);
    const fields: Field[] = [];
    if (t.kind !== 'url')
      fields.push(input('text', wiki ? '显示名称' : embed ? '图片说明' : '显示文字', shown, 'wrap'));
    fields.push(
      input('target', wiki ? '笔记或附件位置' : embed ? '图片来源' : '链接地址', target, 'wrap', true),
    );
    if (embed && !pdf) fields.push(input('size', '显示尺寸（宽或宽x高）', t.size || ''));
    if (pdf) fields.push(input('page', 'PDF 页码', target.match(/(?:#|&)page=(\d+)/)?.[1] || '', 'number'));
    pop.form(
      '编辑' + names[t.kind],
      fields,
      (v) => {
        if (v.page) {
          if (!/^[1-9]\d*$/.test(v.page)) throw Error('页码应为正整数。');
          v.target = /(?:#|&)page=\d+/.test(v.target)
            ? v.target.replace(/([#&])page=\d+/, '$1page=' + v.page)
            : v.target + (v.target.includes('#') ? '&' : '#') + 'page=' + v.page;
        }
        delete v.page;
        if (v.text === shown) delete v.text;
        if (v.size === (t.size || '')) delete v.size;
        doEdit(t, 'edit', v);
      },
      {
        hint: wiki ? '修改显示名称不会重命名目标文件。' : undefined,
        setup: t.kind === 'wiki' ? body => { new NotePicker(c.app, c.path).mount(body, true); } : undefined,
      },
    );
  }
  function table(t: Token) {
    const cells = c.cells?.length ? c.cells : c.cell ? [c.cell] : [];
    const grid = tableGrid(source, t);
    const formats: TableFormat[] = ['Markdown', 'TSV', 'CSV'];
    const copies: CopyGroup[] = [];
    function group(scope: '选区' | '整表') {
      copies.push({
        title: '复制' + scope,
        buttons: formats.map(format => ({
          ...copy(() => tableText(source, tokens, t, format, scope === '选区' ? cells : undefined),
            '复制' + scope + '为 ' + format, ''),
          text: format === 'Markdown' ? 'MD' : format,
        })),
      });
    }
    if (cells.some(({ row, col }) => !Number.isInteger(row) || !Number.isInteger(col) ||
        row < 0 || col < 0 || row >= grid.height || col >= grid.width))
      throw Error('请重新选择表格区域。');
    if (cells.length === 1) {
      const one = copy(() => tableText(source, tokens, t, 'text', cells), '复制单元格内容');
      copies.push({ buttons: [{ ...one, text: '复制内容' }] });
    } else if (cells.length && cells.length < grid.width * grid.height) group('选区');
    group('整表');
    const show = (buttons: Button[]) => pop.tools(buttons, undefined, copies);
    if (!cells.length || !grid.regular) {
      show([]);
      return;
    }
    const { row, col } = cells[0];
    const back = button('返回', 'chevron-left', () => table(t));
    if (cells.length > 1) {
      // Keep native drag selection intact. Alignment affects entire columns,
      // clearing is deliberately limited to the selected cells.
      const cols = new Set(cells.map((cell) => cell.col)).size;
      // Show structural actions only when the whole row or column is selected.
      // A partial drag must never imply that adjacent cells can be removed.
      const axis = cols === 1 && cells.length === grid.height
        ? '列'
        : cells.length === grid.width && cells.every((p) => p.row === cells[0].row)
          ? '行'
          : undefined;
      const align = (op: 'left' | 'center' | 'right') => c.commit(batchTable(source, t, cells, op));
      show([
        button('整列左对齐（' + cols + ' 列）', 'align-left', () => align('left')),
        button('整列居中（' + cols + ' 列）', 'align-center', () => align('center')),
        button('整列右对齐（' + cols + ' 列）', 'align-right', () => align('right')),
        ...(axis ? [word(axis, () => arrange(axis))] : []),
        null,
        button(
          '清空 ' + cells.length + ' 格',
          'eraser',
          () =>
            confirm(
              '清空选中的 ' + cells.length + ' 个单元格？',
              '保留表格的行列和其他内容。',
              () => c.commit(batchTable(source, t, cells, 'clear')),
              '清空',
            ),
          true,
        ),
      ]);
      return;
    }
    function apply(op: string, text?: string) {
      doEdit(t, 'table', { op, row: String(row), col: String(col), ...(text === undefined ? {} : { text }) });
    }
    function editCell() {
      const value = grid.rows[row ? row + 1 : 0][col].trim().replace(/\\\|/g, '|');
      const field = input('text', '第 ' + (row + 1) + ' 行 · 第 ' + (col + 1) + ' 列', value);
      field.inlineStyle = (value, from, to, action) => {
        const edits = format(value, parse(value), { from, to }, action as Kind | 'clear');
        const changes = ChangeSet.of(edits, value.length);
        const start = changes.mapPos(from, 1),
          end = changes.mapPos(to, -1);
        for (const e of edits.slice().reverse())
          value = value.slice(0, e.from) + e.insert + value.slice(e.to);
        return { value, from: Math.min(start, end), to: Math.max(start, end) };
      };
      pop.form('编辑单元格', [field], (v) => apply('cell', v.text), {
        hint: '选中一段文字，可以单独切换它的样式。',
      });
    }
    function arrange(axis: '行' | '列') {
      const rows = axis === '行';
      pop.tools([
        back,
        word('插入' + axis, () => apply(rows ? 'insertRow' : 'insertCol')),
        button(rows ? '上移' : '左移', rows ? 'arrow-up' : 'arrow-left', () =>
          apply(rows ? 'up' : 'moveLeft'),
        ),
        button(rows ? '下移' : '右移', rows ? 'arrow-down' : 'arrow-right', () =>
          apply(rows ? 'down' : 'moveRight'),
        ),
        button(
          '删除' + axis,
          'trash-2',
          () =>
            confirm('删除当前' + axis + '？', '此' + axis + '内的所有单元格都会删除。', () =>
              apply(rows ? 'deleteRow' : 'deleteCol'),
            ),
          true,
        ),
      ]);
    }
    show([
      button('编辑单元格', 'pencil', editCell),
      button('左对齐', 'align-left', () => apply('left')),
      button('居中', 'align-center', () => apply('center')),
      button('右对齐', 'align-right', () => apply('right')),
      null,
      word('行', () => arrange('行')),
      word('列', () => arrange('列')),
    ]);
  }
  function specific(t: Token, extra = false) {
    const kind = t.kind,
      body = bodyText(source, t),
      name = names[kind];
    const edit = (label: string, fn: () => void) => button(label, 'pencil', fn, true);
    const textEdit = () =>
      pop.form(
        '编辑' + name,
        [input('text', name + '内容', body, ['code', 'heading', 'tag'].includes(kind) ? 'text' : 'textarea')],
        (v) => doEdit(t, 'edit', v),
      );
    const plain = (label = '转正文') => button(label, 'remove-formatting', () => doEdit(t, 'plain'), true);
    const remove = (hint: string, label = '移除') => ({
      ...button(label, 'trash-2', () => confirm('移除' + name + '？', hint, () => doEdit(t, 'remove')), true),
      danger: true,
    });
    const btns = (...tools: Button[]) => pop.tools(tools);
    const over = button('文字样式', 'type', appearance, false, !!style);
    const openBtn = button('打开', 'external-link', () => open(t));
    if (kind === 'table') {
      table(t);
      return;
    }
    if (linkKinds.includes(kind)) {
      const row: Button[] = [
        button('编辑' + name, 'link', () => linkPanel(t), true),
        openBtn,
        linkCopy(t),
        null,
      ];
      if (kind !== 'url')
        row.push(
          over,
          button('移除链接', 'unlink', () => doEdit(t, 'plain'), !mobile),
        );
      pop.tools(row);
      return;
    }
    if (kind === 'image' || kind === 'embed') {
      const copyTool = imageCopy(t, extra);
      if (!extra && c.photo?.(t, () => specific(t, true), copyTool)) return;
      const tools: Button[] = [button('编辑' + name, 'pencil', () => linkPanel(t), true), openBtn];
      if (extra) tools.unshift(button('返回排版', 'chevron-left', () => specific(t)));
      if (kind === 'image' || /\.(?:png|jpe?g|svg|gif|webp|avif|bmp|heic|tiff?)(?:[?#]|$)/i.test(t.target || '')) {
        tools.push(
          copyTool,
          button('调整宽度', 'move-horizontal', () =>
            btns(
              button('返回', 'chevron-left', () => specific(t)),
              ...['240', '480', '720', ''].map((size) =>
                word(size || '原尺寸', () => doEdit(t, 'edit', { size }), size === (t.size || '')),
              ),
            ),
          ),
        );
      }
      btns(
        ...tools,
        null,
        button('转链接', 'link', () => doEdit(t, 'toLink'), !mobile),
        remove('只从此处移除引用，原文件不受影响。'),
      );
      return;
    }
    if (kind === 'math' || kind === 'mathBlock') {
      const mode = kind === 'math' ? '行内' : '独立一行';
      const render = (v: Values) => mathPreview(v.text, v.mode !== '行内');
      btns(
        edit('编辑公式', () =>
          pop.form(
            '编辑公式',
            [
              input('text', '表达式', body, 'textarea', true),
              options('mode', '显示位置', mode, ['行内', '独立一行']),
            ],
            (v) => {
              render(v);
              doEdit(t, 'edit', { text: v.text, mode: v.mode === '行内' ? 'inline' : 'block' });
            },
            { preview: (v, el) => el.appendChild(render(v)) },
          ),
        ),
        word(kind === 'math' ? '转独立' : '转行内', () => doEdit(t, 'toggle')),
        plain('转文字'),
      );
      return;
    }
    if (kind === 'code') {
      btns(edit('编辑代码', textEdit), copy(body), null, plain('取消行内代码'));
      return;
    }
    if (kind === 'fence') {
      const lang = t.lang || '',
        diagram = lang === 'mermaid';
      const special = ['query', 'base', 'mermaid'].includes(lang);
      function editCode() {
        const fields = [
          input('lang', '语言', lang),
          input('text', special ? '定义' : '代码', body, 'textarea'),
        ];
        let generation = 0;
        pop.form(
          diagram ? '编辑图表' : '编辑代码块',
          fields,
          async (v) => {
            if (v.lang === 'mermaid') {
              const mermaid = await loadMermaid();
              await mermaid.parse(v.text);
            }
            doEdit(t, 'edit', v);
          },
          {
            code: true,
            preview: !diagram
              ? undefined
              : (v, el) => {
                  const g = ++generation;
                  c.win.setTimeout(async () => {
                    if (!el.isConnected || g !== generation || v.lang !== 'mermaid') return;
                    try {
                      const mermaid = await loadMermaid();
                      await mermaid.parse(v.text);
                      if (el.isConnected && generation === g) {
                        // Render via the native engine, without injecting user-supplied SVG or HTML.
                        const rendered = await mermaid.render('inkdiagram' + Date.now(), v.text);
                        if (!el.isConnected || generation !== g) return;
                        const img = el.createEl('img', { attr: { alt: '图表预览' } });
                        img.style.maxWidth = '100%';
                        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(rendered.svg);
                      }
                    } catch {
                      if (generation === g) el.textContent = '暂时无法渲染，请检查图表定义。';
                    }
                  }, 260);
                },
          },
        );
      }
      btns(
        button(
          lang || '纯文本',
          'code-xml',
          () =>
            pop.form(
              '代码语言',
              [input('lang', '语言（留空则取消语言）', lang)],
              (v) => doEdit(t, 'edit', v),
              { code: true },
            ),
          true,
        ),
        edit('编辑', editCode),
        copy(body),
        null,
        special
          ? word('转代码', () => doEdit(t, 'edit', { lang: '' }))
          : button(
              '转正文',
              'remove-formatting',
              () =>
                pop.form('转为正文？', [], () => doEdit(t, 'plain'), {
                  hint: '保留代码和换行，移除围栏与语言。',
                  confirm: '转为正文',
                  preview: (_, el) => (el.textContent = body),
                }),
              !mobile,
            ),
      );
      return;
    }
    if (kind === 'heading') {
      const levels = () =>
        btns(
          ...[1, 2, 3, 4, 5, 6].map((n) =>
            word('H' + n, () => doEdit(t, 'edit', { level: String(n) }), n === t.level),
          ),
        );
      btns(
        word('H' + t.level + ' ▾', levels, true),
        edit('编辑', textEdit),
        ...(c.views?.(t) ?? []),
        null,
        word('转正文', () =>
          confirm(
            '标题转为正文？',
            '保留文字和行内格式，指向这个标题的链接可能失效。',
            () => doEdit(t, 'plain'),
            '转为正文',
          ),
        ),
      );
      return;
    }
    if (kind === 'list' || kind === 'task') {
      const task = kind === 'task';
      const change = (action: string) => {
        const child = /^\n[ \t]+\S/.test(source.slice(t.to, t.to + 160));
        if (
          (task && t.mark !== ' ' && ['plain', 'number', 'bullet'].includes(action)) ||
          (child && action !== 'toggle')
        )
          confirm(
            '修改列表结构？',
            '可能改变子项的层级或移除原有任务状态，保留项目文字。',
            () => doEdit(t, action),
            '继续',
          );
        else doEdit(t, action);
      };
      const listType = () =>
        btns(
          word('无序', () => change('bullet')),
          word('有序', () => change('number')),
          word('任务', () => change('task')),
          word('正文', () => change('plain')),
        );
      const row: Button[] = [
        button('列表类型', 'list', listType, !mobile),
        ...(c.views?.(t) ?? []),
        button('减少缩进', 'outdent', () => change('outdent')),
        button('增加缩进', 'indent', () => change('indent')),
        null,
      ];
      if (task)
        row.push(
          button('任务状态', 'square-check', () =>
            pop.form('任务状态', [input('mark', '状态字符（空格表示待办）', t.mark || ' ')], (v) =>
              doEdit(t, 'edit', { mark: v.mark || ' ' }),
            ),
          ),
          word('取消任务', () => change('bullet')),
        );
      else row.push(word('转正文', () => change('plain')));
      pop.tools(row);
      return;
    }
    if (kind === 'quote' || kind === 'callout') {
      const isCall = kind === 'callout';
      const fold = source.slice(t.from, t.start).match(/\]([+-])/)?.[1];
      const variants = ['不折叠', '默认展开', '默认收起'];
      const setup = () =>
        pop.form(
          '提示框',
          [
            input('title', '标题', t.title || ''),
            options('mark', '类型', t.mark?.split('|')[0] || 'info', [
              'info',
              'note',
              'tip',
              'abstract',
              'todo',
              'success',
              'question',
              'warning',
              'failure',
              'danger',
              'bug',
              'example',
              'quote',
            ]),
            options('fold', '折叠', variants[fold === '+' ? 1 : fold === '-' ? 2 : 0], variants),
            ...(isCall ? [input('text', '正文', calloutText(source, t), 'textarea')] : []),
          ],
          (v) =>
            doEdit(t, isCall ? 'edit' : 'callout', { ...v, fold: ['', '+', '-'][variants.indexOf(v.fold)] }),
        );
      btns(
        button(isCall ? '提示框设置' : '转提示框', 'info', setup, true),
        isCall ? word('转引用', () => doEdit(t, 'quote')) : copy(body),
        null,
        plain(),
      );
      return;
    }
    if (kind === 'rule') {
      btns(remove('保留上下两段文字的段落边界。', '移除分隔线'));
      return;
    }
    if (kind === 'tag') {
      btns(edit('修改标签', textEdit), plain('取消标签'));
      return;
    }
    if (kind === 'comment') {
      btns(
        edit('查看批注', textEdit),
        word('转正文', () =>
          confirm(
            '将注释公开为正文？',
            '此内容将出现在阅读视图和导出结果中。',
            () => doEdit(t, 'plain'),
            '转为正文',
          ),
        ),
        remove('批注和其中的内容都会移除。'),
      );
      return;
    }
    if (kind === 'blockId') {
      const stem = c.path.replace(/\.md$/i, '');
      const references = () => {
        const hits: string[] = [];
        for (const f of c.app.vault.getMarkdownFiles()) {
          const info = c.app.metadataCache.getFileCache(f);
          if (!info) continue;
          if (
            [...(info.links || []), ...(info.embeds || [])].some((l) => {
              const pos = l.link.lastIndexOf('#^');
              if (pos < 0 || l.link.slice(pos + 2) !== body) return false;
              const dest = l.link.slice(0, pos);
              return (
                (dest ? c.app.metadataCache.getFirstLinkpathDest(dest, f.path)?.path : f.path) === c.path
              );
            })
          )
            hits.push(f.path);
        }
        pop.form('引用来源', [], () => {}, {
          hint: hits.join(' · ') || '当前索引中未发现引用。',
          confirm: '知道了',
        });
      };
      btns(
        copy('[[' + stem + '#^' + body + ']]'),
        word('查看引用', references),
        remove('指向这个段落的链接可能失效。正文不会删除。', '移除 ID'),
      );
      return;
    }
    if (kind === 'foot' || kind === 'footDef' || kind === 'footInline') {
      const def = kind === 'foot' ? tokens.find((o) => o.kind === 'footDef' && o.target === t.target) : t;
      const note = edit('编辑脚注', () =>
        pop.form(
          '编辑脚注',
          [input('text', '脚注内容', def ? bodyText(source, def) : '', 'textarea', true)],
          (v) => doEdit(t, 'edit', v),
          { hint: kind === 'footInline' ? undefined : '同一编号的引用使用同一份脚注。' },
        ),
      );
      if (kind === 'footDef') btns(note);
      else if (kind === 'foot') btns(note, remove('只移除此处的引用，保留共享的脚注定义。', '移除引用'));
      else btns(note, plain(), remove('当前行内脚注的内容也会移除。'));
      return;
    }
    if (kind === 'html') {
      btns(
        word('查看原文', () =>
          pop.form('HTML 原文', [], () => {}, {
            confirm: '关闭',
            preview: (_, el) => (el.textContent = body),
          }),
        ),
      );
      return;
    }
    appearance();
  }
  if (initial === 'link') {
    if (link) linkPanel(link);
    else add();
    return;
  }
  if (initial === 'style' || chosen || !object) {
    appearance();
    return;
  }
  specific(object);
}
