// `node --test tests/js` runs this file (the "main" of package.json): every test file of the folder in one process.
import { readdirSync } from 'node:fs';

const here = new URL('./', import.meta.url);
for (const name of readdirSync(here).filter(f => f.endsWith('.test.mjs')).sort()) {
  await import(new URL(name, here));
}
