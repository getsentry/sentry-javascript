import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'workflow-step-context-test';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      STEP_CONTEXT_WORKFLOW: bindings.workflow({
        name: 'step-context-test-workflow',
        worker: name,
        exportName: 'StepContextTestWorkflow',
      }),
    },
    exports: {
      StepContextTestWorkflow: exports.workflow({ name: 'step-context-test-workflow' }),
    },
  },
});
