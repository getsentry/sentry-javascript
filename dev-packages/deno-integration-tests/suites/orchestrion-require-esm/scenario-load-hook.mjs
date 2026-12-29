// Spawned by test.ts via `deno run`.
import { createRequire, registerHooks } from 'node:module';

registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (url.endsWith('/changed.js')) {
      return { ...result, source: "export const source = 'changed';" };
    }
    if (url.endsWith('/unmarked-package/index.js')) {
      return { ...result, format: 'module' };
    }
    return result;
  },
});

await import('@sentry/deno/import');

const require = createRequire(import.meta.url);
const marked = require('./esm-package/changed.js').source;
const unmarked = require('./unmarked-package/changed.js').source;
const reported = require('./unmarked-package/index.js').unmarked;

// eslint-disable-next-line no-console
console.log(`SCENARIO marked=${marked} unmarked=${unmarked} reported=${reported}`);
