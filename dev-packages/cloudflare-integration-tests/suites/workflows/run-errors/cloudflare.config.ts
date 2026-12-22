import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'workflow-run-errors-test';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      RUN_ERRORS_WORKFLOW: bindings.workflow({
        name: 'run-errors-test-workflow',
        worker: name,
        exportName: 'RunErrorsTestWorkflow',
      }),
    },
    exports: {
      RunErrorsTestWorkflow: exports.workflow({ name: 'run-errors-test-workflow' }),
    },
  },
});
