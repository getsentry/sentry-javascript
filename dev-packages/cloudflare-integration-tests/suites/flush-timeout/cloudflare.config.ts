import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

const name = 'cloudflare-flush-timeout';

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-04',
    entrypoint,
    env: {
      SENTRY_DSN: bindings.secret(),
      SERVER_URL: bindings.secret(),
      CACHE_CLIENT: bindings.text(process.env.CACHE_CLIENT ?? ''),
      SLOW_INGEST: bindings.text(process.env.SLOW_INGEST ?? ''),
      TRACING: bindings.text(process.env.TRACING ?? ''),
      ISSUE_WORKFLOW: bindings.workflow({ name: 'issue-workflow', worker: name, exportName: 'IssueWorkflow' }),
    },
    exports: {
      IssueWorkflow: exports.workflow({ name: 'issue-workflow' }),
    },
  },
});
