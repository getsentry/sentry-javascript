import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'dsc-incoming-trace-without-baggage',
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      SERVER_URL: bindings.secret(),
      SENTRY_TRACE_LIFECYCLE: bindings.text(process.env.SENTRY_TRACE_LIFECYCLE ?? ''),
    },
  },
});
