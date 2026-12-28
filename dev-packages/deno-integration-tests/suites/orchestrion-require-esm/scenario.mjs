// Spawned by test.ts via `deno run`.
import '@sentry/deno/import';

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// eslint-disable-next-line no-console
console.log(`SCENARIO js=${require('./esm/index.js').value} mjs=${require('./esm/index.mjs').value}`);
