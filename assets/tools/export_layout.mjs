// Writes the table's static layout (the same TableStaticLayout the renderers get) to assets/blender/table-layout.json,
// so the Blender scripts model from the game's own geometry. Run from the repo root: node assets/tools/export_layout.mjs
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const cache = join(root, 'node_modules', '.cache', 'tools');
mkdirSync(cache, { recursive: true });
const out = join(cache, 'export_layout.mjs');
await build({
  stdin: {
    contents: `
      import RAPIER from '@dimforge/rapier2d-compat';
      import { Table } from './src/table';
      import { buildStaticLayout } from './src/render/snapshot';
      await RAPIER.init();
      const L = buildStaticLayout(new Table(RAPIER, () => {}));
      process.stdout.write(JSON.stringify(L));
    `,
    resolveDir: root, loader: 'ts', sourcefile: 'export_layout_entry.ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'error',
  banner: { js: "import{createRequire}from'module';const require=createRequire(import.meta.url);" },
});
const json = execFileSync(process.execPath, [out], { encoding: 'utf8', maxBuffer: 1 << 24 });
const file = join(root, 'assets', 'blender', 'table-layout.json');
writeFileSync(file, JSON.stringify(JSON.parse(json), null, 1) + '\n');
console.log('wrote', file);
