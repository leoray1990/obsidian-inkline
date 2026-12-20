import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
const result = await build({
  entryPoints: ['main.ts'],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2021',
  // Obsidian must own CodeMirror's extensions and state classes on both platforms.
  external: ['obsidian', '@codemirror/state', '@codemirror/view'],
  metafile: true,
  outfile: 'main.js',
  legalComments: 'inline',
  minify: false,
});
const allowed = new Set(['obsidian', '@codemirror/state', '@codemirror/view']);
for (const item of result.metafile.outputs['main.js'].imports)
  if (!allowed.has(item.path)) throw Error('Unexpected runtime dependency: ' + item.path);
const licenses = [];
for (const name of ['@lezer/markdown', '@lezer/common', '@lezer/highlight']) {
  if (Object.keys(result.metafile.inputs).some((key) => key.includes('node_modules/' + name + '/')))
    licenses.push(name + '\n' + (await readFile('node_modules/' + name + '/LICENSE', 'utf8')));
}
if (licenses.length)
  await writeFile('main.js', (await readFile('main.js', 'utf8')) + '\n/*\n' + licenses.join('\n') + '\n*/\n');
await writeFile(
  'styles.css',
  (await Promise.all(['editor.css', 'popup.css', 'layout.css', 'section.css', 'section-fields.css', 'mind.css', 'columns.css', 'column-entry.css']
    .map((file) => readFile(file, 'utf8')))).join('\n'),
);
