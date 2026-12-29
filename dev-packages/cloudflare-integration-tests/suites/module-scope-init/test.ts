import type { Event } from '@sentry/core';
import { expect, it } from 'vitest';
import { createRunner } from '../../runner';

it('sends an error captured in a HEAD request without a later request', async ({ signal }) => {
  const runner = createRunner(__dirname).start(signal);

  await runner.makeRequestAndWaitForEnvelope('head', '/', envelope => {
    const event = envelope[1][0][1] as Event;
    expect(event.exception?.values?.[0]?.value).toBe('Error in HEAD request');
  });
});
