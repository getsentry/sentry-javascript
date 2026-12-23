import type { Envelope } from '@sentry/core';
import { expect, it } from 'vitest';
import { createRunner } from '../../../runner';

interface TriggerResponse {
  id: string;
}

interface StatusResponse {
  id: string;
  status: { status: string };
}

interface SentException {
  type?: string;
  value?: string;
  mechanism?: { handled?: boolean; type?: string };
}

async function waitForWorkflowStatus(
  makeRequest: <T>(method: 'get' | 'post', path: string) => Promise<T | undefined>,
  workflowId: string,
): Promise<StatusResponse | undefined> {
  for (let i = 0; i < 30; i++) {
    const status = await makeRequest<StatusResponse>('get', `/workflow-status/${workflowId}`);
    if (status?.status?.status === 'errored' || status?.status?.status === 'complete') {
      return status;
    }
    await new Promise(r => setTimeout(r, 200));
  }
  return undefined;
}

const flushMarkerMatcher = (envelope: Envelope): void => {
  const [, items] = envelope;
  const [itemHeader, itemBody] = items[0] as [{ type: string }, Record<string, unknown>];

  expect(itemHeader.type).toBe('event');
  expect(itemBody.message).toBe('flush-marker');
};

async function expectWorkflowErrors(
  signal: AbortSignal,
  mode: string,
  status: 'errored' | 'complete',
  ...errors: SentException[]
): Promise<void> {
  const runner = createRunner(__dirname).expect(flushMarkerMatcher).start(signal);

  // The workflow can finish before waitUntil flushes its errors. Wait for each error before
  // sending the marker so a duplicate in between fails the marker expectation.
  const trigger = await runner.makeRequestAndWaitForEnvelope<TriggerResponse>(
    'get',
    `/trigger-workflow?mode=${mode}`,
    errors.map(expected => (envelope: Envelope) => {
      const [header, event] = envelope[1][0] as [{ type: string }, { exception?: { values?: SentException[] } }];
      expect(header.type).toBe('event');
      expect(event.exception?.values?.[0]).toMatchObject(expected);
    }),
  );
  expect(trigger?.id).toBeDefined();

  const result = await waitForWorkflowStatus(runner.makeRequest.bind(runner), trigger!.id);
  expect(result?.status?.status).toBe(status);

  await runner.makeRequest('get', '/flush-marker');
  await runner.completed();
}

it.for([
  { mode: 'throw-before-step', type: 'TypeError', value: 'Thrown before any step' },
  { mode: 'non-retryable-before-step', type: 'NonRetryableError', value: 'Non-retryable before any step' },
  { mode: 'throw-after-step', type: 'Error', value: 'Thrown after a successful step' },
  { mode: 'wait-for-event-timeout', type: 'Error', value: expect.stringContaining('timed out') },
  { mode: 'step-timeout', type: 'Error', value: expect.stringContaining('timed out') },
])(
  'captures one unhandled error when run() fails outside a step callback ($mode)',
  async ({ mode, type, value }, { signal }) => {
    await expectWorkflowErrors(signal, mode, 'errored', {
      type,
      value,
      mechanism: { handled: false, type: 'auto.faas.cloudflare.workflow' },
    });
  },
);

// TODO: Enable once https://github.com/cloudflare/workers-sdk/issues/17804 is fixed. The Workflows engine can
// cancel `run()` before `step.do()` rejects, so the error is lost.
it.skip('captures one unhandled error when a step result is not serializable', async ({ signal }) => {
  await expectWorkflowErrors(signal, 'non-serializable', 'errored', {
    type: 'Error',
    value: expect.stringContaining('not serialisable'),
    mechanism: { handled: false, type: 'auto.faas.cloudflare.workflow' },
  });
});

it('captures an error thrown inside a step callback only one time', async ({ signal }) => {
  await expectWorkflowErrors(signal, 'throw-in-step', 'errored', {
    type: 'Error',
    value: 'Thrown inside the step callback',
    mechanism: { handled: true, type: 'auto.faas.cloudflare.workflow' },
  });
});

it('captures no second error when run() catches a failed step', async ({ signal }) => {
  await expectWorkflowErrors(signal, 'caught-step-error', 'complete', { value: 'Thrown inside the step callback' });
});

it('captures the step error and the new error when run() replaces a failed step error', async ({ signal }) => {
  await expectWorkflowErrors(
    signal,
    'rethrow-new-error',
    'errored',
    {
      value: 'Thrown inside the step callback',
      mechanism: { handled: true, type: 'auto.faas.cloudflare.workflow' },
    },
    {
      value: 'Thrown by run() after the failed step',
      mechanism: { handled: false, type: 'auto.faas.cloudflare.workflow' },
    },
  );
});
