import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'cloudflare-instrument-fetcher';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      SENTRY_TRACES_SAMPLE_RATE: bindings.text('1'),
      ECHO_HEADERS_DO: bindings.durableObject({ worker: name, exportName: 'EchoHeadersDurableObject' }),
    },
    exports: {
      EchoHeadersDurableObject: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
