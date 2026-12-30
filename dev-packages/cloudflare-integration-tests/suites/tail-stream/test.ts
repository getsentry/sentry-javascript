import type { Event } from '@sentry/core';
import { expect, it } from 'vitest';
import { createRunner } from '../../runner';

it('captures errors thrown by the handler that tailStream returns', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .expect(envelope => {
      const event = envelope[1][0]?.[1] as Event;
      expect(event.exception?.values?.[0]).toEqual(
        expect.objectContaining({
          type: 'Error',
          value: 'Error from the tailStream outcome handler',
          mechanism: { type: 'auto.faas.cloudflare.tail_stream', handled: false },
        }),
      );
    })
    .start(signal);

  await runner.makeRequest('get', '/');
  await runner.completed();
});
