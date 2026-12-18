import { expect, test } from '@playwright/test';
import { getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { FUNCTION } from '@sentry/conventions/op';
import { APP_NAME, RUNTIME } from './constants';

test.skip(RUNTIME !== 'cloudflare', 'Void has Workflows only on Cloudflare');

// Void exports the class as `export const GreetWorkflow = __createWorkflowEntrypoint(...)` in the entry it generates,
// and no config file names it.
test('sends a span for a step of a Workflow', async ({ baseURL }) => {
  const stepSpanPromise = waitForStreamedSpan(APP_NAME, span => getSpanOp(span) === FUNCTION && span.name === 'greet');

  const response = await fetch(`${baseURL}/api/workflow`);
  expect(response.status).toBe(200);

  const stepSpan = await stepSpanPromise;
  expect(stepSpan.attributes[SENTRY_ORIGIN]?.value).toBe('auto.faas.cloudflare.workflow');
});
