import type { Event } from '@sentry/core';
import { expect, inject, it } from 'vitest';
import { createRunner } from '../../runner';

it('captures errors thrown by fetch of a default-exported WorkerEntrypoint', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .ignore('span')
    .expect(envelope => {
      const event = envelope[1][0][1] as Event;
      expect(event.exception?.values?.[0]?.value).toBe('Test error from WorkerEntrypoint fetch');
      expect(event.exception?.values?.[0]?.mechanism).toEqual({ type: 'auto.http.cloudflare', handled: false });
    })
    .start(signal);

  await runner.makeRequest('get', '/', { expectError: true });
  await runner.completed();
});

// Regression test for https://github.com/getsentry/sentry-javascript/issues/27091
it.skipIf(inject('setup') === 'wrangler')(
  'passes a this.ctx.exports entrypoint called with props as an RPC argument',
  async ({ signal }) => {
    const runner = createRunner(__dirname).start(signal);

    const response = await runner.makeRequest<string>('get', '/ctx-exports-stub-over-rpc');

    expect(response).toBe('Hello from Greeter');
  },
);

// Regression test for https://github.com/getsentry/sentry-javascript/issues/27881
it('a HEAD request does not leak its isolation scope into later requests', async ({ signal }) => {
  const runner = createRunner(__dirname).ignore('span').start(signal);

  await runner.makeRequest('head', '/');

  await runner.makeRequestAndWaitForEnvelope(
    'get',
    '/',
    envelope => {
      const event = envelope[1][0][1] as Event;
      expect(event.exception?.values?.[0]?.value).toBe('Test error from WorkerEntrypoint fetch');
      expect(event.tags?.head_tag).toBeUndefined();
    },
    { expectError: true },
  );
});
