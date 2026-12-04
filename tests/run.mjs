// Bundles each tests/*.test.ts with esbuild (already a Vite dependency) and runs it in Node.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'node_modules', '.cache', 'tests');
mkdirSync(out, { recursive: true });
let failed = false;
for (const f of readdirSync(here).filter((n) => n.endsWith('.test.ts'))) {
  const file = join(out, f.replace(/\.ts$/, '.mjs'));
  await build({
    entryPoints: [join(here, f)], bundle: true, platform: 'node', format: 'esm', outfile: file, logLevel: 'error',
    banner: { js: "import{createRequire}from'module';const require=createRequire(import.meta.url);" },
  });
  console.log(`\n=== ${f} ===`);
  try {
    execFileSync(process.execPath, [file], { stdio: 'inherit' });
  } catch {
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
