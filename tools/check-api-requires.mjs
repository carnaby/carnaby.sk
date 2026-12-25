// Loads every package that the bundled api `require()`s, the way the container does at start. The bundle keeps npm
// packages external, and lint, typecheck, tests and build all pass for a package that Node can not `require()`
// (no entry for it in `exports`, top-level await), so without this the deployed container would be the first to fail.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const bundle = new URL('../dist/apps/api/main.js', import.meta.url);
const names = new Set([...readFileSync(bundle, 'utf8').matchAll(/^module\.exports = require\("([^"]+)"\);$/gm)].map((m) => m[1]));
if (names.size === 0) throw new Error('no external packages found in dist/apps/api/main.js -- has the bundle format changed?');

const require = createRequire(bundle);
const failed = [];
for (const name of names) {
  try {
    require(name);
  } catch (error) {
    failed.push(`${name}: ${error.code ?? ''} ${error.message}`);
  }
}
if (failed.length > 0) {
  console.error(`The api can not load ${failed.length} of ${names.size} packages:\n${failed.join('\n')}`);
  process.exit(1);
}
console.log(`The api can load all ${names.size} external packages.`);
