import { expect, test } from '@playwright/test';
import { waitForEnvelopeItem, waitForError } from '@sentry-internal/test-utils';

test('Sends an error thrown in a task to Sentry', async ({ request }) => {
  const errorEventPromise = waitForError('nitro-3', event => {
    return !!event.exception?.values?.some(v => v.value === 'This is a task error');
  });

  await request.get('/api/test-task-error');

  const errorEvent = await errorEventPromise;

  expect(errorEvent.exception?.values).toEqual([
    expect.objectContaining({
      type: 'Error',
      value: 'This is a task error',
      mechanism: expect.objectContaining({
        handled: false,
        type: 'auto.function.nitro.task',
      }),
    }),
  ]);
  expect(errorEvent.contexts?.nitro).toEqual({ task: 'test-error' });
});

for (const [task, route, status] of [
  ['test-success', '/api/test-task-success', 'ok'],
  ['test-error', '/api/test-task-error', 'error'],
] as const) {
  test(`Sends a paired ${status} check-in for a scheduled Nitro task`, async ({ request }) => {
    const checkIn = (expectedStatus: string) =>
      waitForEnvelopeItem('nitro-3', ([header, payload]) => {
        const item = payload as { monitor_slug?: string; status?: string };
        return header.type === 'check_in' && item.monitor_slug === task && item.status === expectedStatus;
      });
    const started = checkIn('in_progress');
    const finished = checkIn(status);

    expect((await request.get(`${route}?scheduled=true`)).ok()).toBe(true);

    const [, start] = await started;
    const [, end] = await finished;
    expect(start).toMatchObject({
      check_in_id: expect.any(String),
      monitor_config: { schedule: { type: 'crontab', value: '0 5 * * *' } },
    });
    expect(end).toMatchObject({ check_in_id: (start as { check_in_id: string }).check_in_id });
  });
}
