import { expect, test } from '@playwright/test';
import { waitForError } from '@sentry-internal/test-utils';

test('does not leak scope data of the cold start request into later requests with tracing disabled', async ({
  request,
}) => {
  const coldErrorPromise = waitForError('nextjs-16-adapter', event => {
    return event.exception?.values?.[0]?.value === 'Untraced route error cold';
  });
  const warmErrorPromise = waitForError('nextjs-16-adapter', event => {
    return event.exception?.values?.[0]?.value === 'Untraced route error warm';
  });

  await request.get('/api/untraced-isolation?id=cold');
  await request.get('/api/untraced-isolation?id=warm');

  const coldError = await coldErrorPromise;
  const warmError = await warmErrorPromise;
  const warmRouteBreadcrumbs = (warmError.breadcrumbs ?? [])
    .map(breadcrumb => breadcrumb.message)
    .filter(message => message?.startsWith('route breadcrumb'));

  expect(coldError.user?.id).toBe('user-of-cold-request');
  expect(warmError.user?.id).toBeUndefined();
  expect(warmRouteBreadcrumbs).toEqual(['route breadcrumb warm']);
});
