import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'cloudflare-vite-autoinstrument-workflow-reexport-instrumented';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      MY_WORKFLOW: bindings.workflow({ name: 'my-workflow-reexport', worker: name, exportName: 'MyWorkflow' }),
    },
    exports: {
      MyWorkflow: exports.workflow({ name: 'my-workflow-reexport' }),
    },
  },
});
