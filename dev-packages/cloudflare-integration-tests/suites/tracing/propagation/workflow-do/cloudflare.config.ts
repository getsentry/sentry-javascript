import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'cloudflare-durable-objects';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      SENTRY_TRACES_SAMPLE_RATE: bindings.text('1'),
      MY_DURABLE_OBJECT: bindings.durableObject({ worker: name, exportName: 'MyDurableObject' }),
      MY_WORKFLOW: bindings.workflow({ name: 'my-workflow', worker: name, exportName: 'MyWorkflow' }),
    },
    exports: {
      MyDurableObject: exports.durableObject({ storage: 'sqlite' }),
      MyWorkflow: exports.workflow({ name: 'my-workflow' }),
    },
  },
});
