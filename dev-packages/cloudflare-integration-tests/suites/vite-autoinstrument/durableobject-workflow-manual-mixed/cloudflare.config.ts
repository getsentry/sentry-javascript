import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'cloudflare-vite-autoinstrument-durableobject-workflow-manual-mixed';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      COUNTER: bindings.durableObject({ worker: name, exportName: 'Counter' }),
      MY_WORKFLOW: bindings.workflow({ name: 'my-workflow', worker: name, exportName: 'MyWorkflow' }),
    },
    exports: {
      Counter: exports.durableObject({ storage: 'sqlite' }),
      MyWorkflow: exports.workflow({ name: 'my-workflow' }),
    },
  },
});
