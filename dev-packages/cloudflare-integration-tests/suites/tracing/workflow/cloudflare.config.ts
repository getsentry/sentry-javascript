import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'workflow-worker';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      SENTRY_TRACES_SAMPLE_RATE: bindings.text('1'),
      MY_WORKFLOW: bindings.workflow({ name: 'my-workflow', worker: name, exportName: 'MyWorkflow' }),
    },
    exports: {
      MyWorkflow: exports.workflow({ name: 'my-workflow' }),
    },
  },
});
