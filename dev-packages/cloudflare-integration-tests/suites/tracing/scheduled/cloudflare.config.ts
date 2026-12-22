import { bindings, defineConfig, triggers } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'scheduled-worker',
    compatibilityDate: '2026-08-04',
    entrypoint,
    triggers: [triggers.scheduled({ schedule: '* * * * *' })],
    env: {
      SENTRY_DSN: bindings.secret(),
      SENTRY_TRACES_SAMPLE_RATE: bindings.text('1'),
    },
  },
});
