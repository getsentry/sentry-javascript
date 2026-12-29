// Spawned by test.ts via `deno run`.
import '@sentry/deno/import';

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { js, mjs, unmarked } = require('./fixture.cjs');

// eslint-disable-next-line no-console
console.log(`SCENARIO js=${js} mjs=${mjs} unmarked=${unmarked}`);
