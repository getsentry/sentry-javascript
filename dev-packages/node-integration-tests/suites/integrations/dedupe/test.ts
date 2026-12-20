import type { Event } from '@sentry/node';
import { afterAll, describe, test } from 'vitest';
import { cleanupChildProcesses, createRunner } from '../../../utils/runner';

describe('Dedupe integration', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  test('drops an event that duplicates the event captured right before it', async () => {
    await createRunner(__dirname, 'scenario.ts')
      .unignore('client_report')
      // Event processing is async, so on Bun a later event can be sent before an earlier one.
      .unordered()
      .expect({ event: { exception: { values: [{ type: 'Error', value: 'duplicate error' }] } } })
      .expect({ event: { message: 'duplicate message' } })
      // Same error as the first event, but not a duplicate of the message event right before it.
      .expect({ event: { exception: { values: [{ type: 'Error', value: 'duplicate error' }] } } })
      .expect({
        client_report: {
          discarded_events: [{ category: 'error', quantity: 2, reason: 'event_processor' }],
        },
      })
      .start()
      .completed();
  });

  test('compares all linked errors of an event', async () => {
    const eventWith = (cause: string, error: string): { event: Event } => ({
      event: { exception: { values: [{ value: cause }, { value: error }] } },
    });

    await createRunner(__dirname, 'scenario-linked-errors.ts')
      .unignore('client_report')
      // Event processing is async, so on Bun a later event can be sent before an earlier one.
      .unordered()
      .expect(eventWith('shared cause', 'first error'))
      .expect(eventWith('shared cause', 'second error'))
      // Same errors, but captured in two different places.
      .expect(eventWith('cause without frames', 'same message'))
      .expect(eventWith('cause without frames', 'same message'))
      .expect({
        client_report: {
          discarded_events: [{ category: 'error', quantity: 1, reason: 'event_processor' }],
        },
      })
      .start()
      .completed();
  });

  test('sends duplicate events when the integration is removed', async () => {
    await createRunner(__dirname, 'scenario-without-dedupe.ts')
      .expect({ event: { exception: { values: [{ type: 'Error', value: 'duplicate error' }] } } })
      .expect({ event: { exception: { values: [{ type: 'Error', value: 'duplicate error' }] } } })
      .start()
      .completed();
  });
});
