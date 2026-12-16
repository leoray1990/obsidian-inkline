import { build } from 'esbuild';
import { readdir, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
const entries = (await readdir('.')).filter((file) => file.endsWith('.test.ts'));
if (!entries.length) throw Error('Missing tests');
for (const source of entries) {
  const outfile = source.replace('.ts', '.run.cjs');
  await build({ entryPoints: [source], bundle: true, platform: 'node', outfile });
  try {
    execFileSync(process.execPath, [outfile], { stdio: 'inherit' });
  } finally {
    await rm(outfile, { force: true });
  }
}
