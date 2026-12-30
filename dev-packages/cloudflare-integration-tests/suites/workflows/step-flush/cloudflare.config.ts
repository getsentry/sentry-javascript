import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'cloudflare-workflow-step-flush';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      SENTRY_TRACES_SAMPLE_RATE: bindings.text('1'),
      SLEEP_WORKFLOW: bindings.workflow({ name: 'sleep-workflow', worker: name, exportName: 'SleepWorkflow' }),
    },
    exports: {
      SleepWorkflow: exports.workflow({ name: 'sleep-workflow' }),
    },
  },
});
