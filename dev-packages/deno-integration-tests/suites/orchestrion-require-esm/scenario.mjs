// Spawned by test.ts via `deno run`.
import '@sentry/deno/import';

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const values = ['./esm/index.js', './esm/index.mjs', './unmarked/index.js'].map(file => require(file).value);

// eslint-disable-next-line no-console
console.log(`SCENARIO ${values.join(',')}`);
