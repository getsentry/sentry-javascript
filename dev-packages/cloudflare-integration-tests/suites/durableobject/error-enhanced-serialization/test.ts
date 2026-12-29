import type { Envelope, Event } from '@sentry/core';
import { expect, it } from 'vitest';
import { createRunner } from '../../../runner';

it('captures an error thrown by a Durable Object fetch handler only once', async ({ signal }) => {
  const expectSpan = (envelope: Envelope): void => {
    expect(envelope[1][0]?.[0].type).toBe('span');
  };

  const runner = createRunner(__dirname)
    .expect(envelope => {
      const event = envelope[1]?.[0]?.[1] as Event;
      expect(event.exception?.values?.[0]?.value).toBe('Test error from Durable Object fetch handler');
      expect(event.exception?.values?.[0]?.mechanism).toEqual({
        type: 'auto.faas.cloudflare.durable_object',
        handled: false,
      });
    })
    .expectN(2, expectSpan)
    .unordered()
    .failOnUnexpected()
    .start(signal);

  await runner.makeRequest('get', '/', { expectError: true });
  await runner.completed();
});
