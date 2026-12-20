type Part = string | { type: string; content: Part | Part[] };
interface Prism {
  languages: Record<string, unknown>;
  tokenize(text: string, grammar: object): Part[];
}

// Prefer common fence names, then expose the rest of this installation's
// grammars. Keep Obsidian's own fence types available without running them.
const common = [
  'javascript',
  'typescript',
  'python',
  'json',
  'html',
  'css',
  'bash',
  'sql',
  'java',
  'go',
  'rust',
  'cpp',
  'csharp',
  'yaml',
  'markdown',
];
const builtin = ['mermaid', 'query', 'base'];
const aliases: Record<string, string> = {
  js: 'javascript',
  ts: 'typescript',
  py: 'python',
  sh: 'bash',
  shell: 'bash',
  yml: 'yaml',
  md: 'markdown',
  'c++': 'cpp',
  'c#': 'csharp',
  html: 'markup',
  xml: 'markup',
};

export function grammarFor(languages: Prism['languages'], language: string): object | undefined {
  const id = language.trim().toLowerCase();
  for (const key of [id, aliases[id]]) {
    if (!key || !Object.prototype.hasOwnProperty.call(languages, key)) continue;
    const value = languages[key];
    if (value && typeof value === 'object') return value;
  }
}

export function languageOptions(languages: Prism['languages'] | undefined, query: string) {
  const q = query.trim().toLowerCase();
  const supported = languages
    ? Object.keys(languages)
        .filter((k) => grammarFor(languages, k))
        .sort()
    : [];
  const ids = new Set([
    ...common.filter((k) => !languages || grammarFor(languages, k)),
    ...builtin,
    ...supported,
  ]);
  const rank = (k: string) =>
    k === q ? 0 : aliases[q] === k ? 1 : k.startsWith(q) ? 2 : k.includes(q) ? 3 : 4;
  return [...ids].filter((k) => rank(k) < 4).sort((a, b) => rank(a) - rank(b));
}

/** Textarea owns input, IME, clipboard, undo and accessibility. The mirror
 * only paints inert text nodes. Never inject syntax highlighter HTML. */
function attachMirror(input: HTMLTextAreaElement) {
  const doc = input.ownerDocument;
  const surface = doc.createElement('div');
  surface.className = 'inkline-code-surface';
  const mirror = doc.createElement('pre');
  mirror.className = 'inkline-code-mirror';
  mirror.setAttribute('aria-hidden', 'true');
  input.before(surface);
  surface.append(mirror, input);
  input.wrap = 'off';
  const scroll = () => {
    mirror.style.transform = 'translate(' + -input.scrollLeft + 'px,' + -input.scrollTop + 'px)';
  };
  input.addEventListener('scroll', scroll, { passive: true });
  const append = (parent: Node, parts: Part | Part[]) => {
    if (Array.isArray(parts)) for (const part of parts) append(parent, part);
    else if (typeof parts === 'string') parent.appendChild(doc.createTextNode(parts));
    else {
      const span = doc.createElement('span');
      span.dataset.token = parts.type;
      append(span, parts.content);
      parent.appendChild(span);
    }
  };
  return (prism: Prism | undefined, language: string) => {
    const grammar = prism && grammarFor(prism.languages, language);
    if (prism && grammar && input.value) {
      try {
        const fragment = doc.createDocumentFragment();
        append(fragment, prism.tokenize(input.value, grammar));
        // A grammar must never be able to change what the user sees or saves.
        if (fragment.textContent === input.value) {
          mirror.replaceChildren(fragment);
          surface.classList.add('inkline-syntax');
          scroll();
          return;
        }
      } catch {
        /* Unsupported or broken grammars leave a readable plain editor. */
      }
    }
    surface.classList.remove('inkline-syntax');
    mirror.replaceChildren();
  };
}

let listId = 0;
export function enhanceCodePanel(
  lang: HTMLInputElement,
  code: HTMLTextAreaElement | undefined,
  load: () => Promise<Prism>,
) {
  const doc = lang.ownerDocument;
  const win = doc.defaultView!;
  for (const el of code ? [lang, code] : [lang]) {
    el.autocapitalize = 'off';
    el.spellcheck = false;
    el.setAttribute('autocorrect', 'off');
  }
  let prism: Prism | undefined;
  const paint = code && attachMirror(code);
  let pending = 0;
  const refresh = () => {
    if (!code || !paint) return;
    win.clearTimeout(pending);
    // Long pasted blocks can generate thousands of spans. Show the editable
    // text immediately during a burst, then tokenize the latest draft once.
    if (code.textLength > 4096) {
      paint(undefined, '');
      pending = win.setTimeout(() => {
        if (code.isConnected) paint(prism, lang.value);
      }, 140);
    } else paint(prism, lang.value);
  };
  code?.addEventListener('input', (e) => {
    if (!(e as InputEvent).isComposing) refresh();
  });
  code?.addEventListener('compositionstart', () => {
    win.clearTimeout(pending);
    paint?.(undefined, '');
  });
  code?.addEventListener('compositionend', refresh);

  const label = lang.parentElement!;
  const wrapper = doc.createElement('div');
  wrapper.className = 'inkline-language';
  label.before(wrapper);
  const toggle = doc.createElement('button');
  toggle.type = 'button';
  toggle.tabIndex = -1;
  toggle.className = 'inkline-language-toggle';
  toggle.setAttribute('aria-label', '选择代码语言');
  const list = doc.createElement('div');
  list.id = 'inkline-languages-' + ++listId;
  list.className = 'inkline-languages';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', '代码语言');
  wrapper.append(label, toggle, list);
  lang.setAttribute('role', 'combobox');
  lang.setAttribute('aria-autocomplete', 'list');
  lang.setAttribute('aria-controls', list.id);
  lang.placeholder = '搜索语言或输入自定义名称';
  let current = -1;
  let query: string | undefined;
  function collapse() {
    query = undefined;
    list.hidden = true;
    lang.setAttribute('aria-expanded', 'false');
    lang.removeAttribute('aria-activedescendant');
    current = -1;
  }
  function choose(value: string) {
    if (lang.disabled) return;
    lang.value = value;
    lang.dispatchEvent(new win.Event('input', { bubbles: true }));
    (code ?? lang).focus({ preventScroll: true });
    collapse();
  }
  function suggest(value: string) {
    collapse();
    query = value;
    const ids = languageOptions(prism?.languages, query);
    if (!ids.length) return; // Custom language names are valid values too.
    const fragment = doc.createDocumentFragment();
    for (const [i, id] of ids.entries()) {
      const row = doc.createElement('div');
      row.id = list.id + '-' + i;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      row.textContent = id;
      row.addEventListener('click', () => choose(id));
      fragment.appendChild(row);
    }
    list.replaceChildren(fragment);
    list.hidden = false;
    list.scrollTop = 0;
    lang.setAttribute('aria-expanded', 'true');
  }
  function move(step: number) {
    if (list.hidden) suggest(lang.value);
    if (list.hidden) return;
    const count = list.childElementCount;
    list.children[current]?.setAttribute('aria-selected', 'false');
    current = current < 0 ? (step > 0 ? 0 : count - 1) : (current + step + count) % count;
    const row = list.children[current] as HTMLElement;
    row.setAttribute('aria-selected', 'true');
    lang.setAttribute('aria-activedescendant', row.id);
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }
  collapse();
  lang.addEventListener('focus', () => {
    lang.select();
    suggest('');
  });
  lang.addEventListener('input', (e) => {
    refresh();
    if (!(e as InputEvent).isComposing) suggest(lang.value);
  });
  lang.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') move(e.key === 'ArrowDown' ? 1 : -1);
    else if (e.key === 'Enter' && current >= 0) choose(list.children[current].textContent!);
    else if (e.key === 'Escape' && !list.hidden) collapse();
    else {
      if (e.key === 'Tab') collapse();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  });
  // Keep the input active while tapping or scrolling through options.
  wrapper.addEventListener('mousedown', (e) => {
    if (e.target !== lang) e.preventDefault();
  });
  toggle.addEventListener('click', () => {
    if (!list.hidden) return collapse();
    lang.focus({ preventScroll: true });
    suggest('');
  });
  wrapper.parentElement!.addEventListener('focusin', (e) => {
    if (!wrapper.contains(e.target as Node)) collapse();
  });
  // Load lazily, and ignore completion after cancel or a panel switch.
  void Promise.resolve()
    .then(load)
    .then((value) => {
      if (!lang.isConnected || !value?.languages) return;
      prism = value;
      refresh();
      if (query !== undefined && doc.activeElement === lang) suggest(query);
    })
    .catch(() => {
      /* Keep manual language entry and the original textarea. */
    });
}
