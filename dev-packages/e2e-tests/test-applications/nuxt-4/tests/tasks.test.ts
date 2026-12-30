import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { waitForEnvelopeItem, waitForError } from '@sentry-internal/test-utils';

test('captures errors from manually run Nitro tasks', async ({ request }) => {
  const errorPromise = waitForError('nuxt-4', event => {
    return !!event.exception?.values?.some(value => value.value === 'This is a manual task error');
  });

  expect((await request.get('/api/test-task?task=manual')).ok()).toBe(true);

  const error = await errorPromise;
  expect(error.exception?.values).toEqual([
    expect.objectContaining({
      type: 'Error',
      value: 'This is a manual task error',
      mechanism: expect.objectContaining({
        handled: false,
        type: 'auto.function.nitro.task',
      }),
    }),
  ]);
  expect(error.contexts?.nitro).toEqual({ task: 'test-manual-error' });
});

test('captures a task error with a cause once when the route does not catch it', async ({ request }) => {
  const id = randomUUID();
  // The route flushes before it runs the task, so the error of this second request arrives after every event of the
  // first one.
  const barrierId = randomUUID();
  const thrownErrors: { value?: string; mechanism?: { type?: string } }[] = [];
  const barrierPromise = waitForError('nuxt-4', event => {
    thrownErrors.push(event.exception?.values?.at(-1) ?? {});
    return !!thrownErrors.at(-1)?.value?.endsWith(barrierId);
  });

  expect((await request.get(`/api/test-task-unhandled?id=${id}`)).status()).toBe(500);
  expect((await request.get(`/api/test-task-unhandled?id=${barrierId}`)).status()).toBe(500);
  await barrierPromise;

  const mechanismTypes = thrownErrors.filter(error => error.value?.endsWith(id)).map(error => error.mechanism?.type);
  expect(mechanismTypes).toEqual(['auto.function.nitro.task']);
});

for (const [task, name, status] of [
  ['success', 'test-scheduled-success', 'ok'],
  ['error', 'test-scheduled-error', 'error'],
] as const) {
  test(`sends paired ${status} check-ins for a scheduled Nitro task`, async ({ request }) => {
    const checkIn = (expectedStatus: string) =>
      waitForEnvelopeItem('nuxt-4', ([header, payload]) => {
        const item = payload as { monitor_slug?: string; status?: string };
        return header.type === 'check_in' && item.monitor_slug === name && item.status === expectedStatus;
      });
    const started = checkIn('in_progress');
    const finished = checkIn(status);

    expect((await request.get(`/api/test-task?task=${task}&scheduled=true`)).ok()).toBe(true);

    const [, start] = await started;
    const [, end] = await finished;
    expect(start).toMatchObject({
      check_in_id: expect.any(String),
      monitor_config: { schedule: { type: 'crontab', value: '0 5 * * *' }, timezone: expect.any(String) },
    });
    expect(end).toMatchObject({ check_in_id: (start as { check_in_id: string }).check_in_id });
  });
}
