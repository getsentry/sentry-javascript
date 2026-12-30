import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment, waitForError } from '@sentry-internal/test-utils';

const APP_NAME = 'nestjs-12';

test('Sends exception to Sentry once', async ({ baseURL }) => {
  let errorEventCount = 0;

  const errorEventPromise = waitForError(APP_NAME, event => {
    return !event.type && event.exception?.values?.[0]?.value === 'This is an exception with id 123';
  });

  const nextErrorEventPromise = waitForError(APP_NAME, event => {
    const value = event.exception?.values?.[0]?.value;
    if (value === 'This is an exception with id 123') {
      errorEventCount++;
    }
    return value === 'This is an exception with id after-123';
  });

  const response = await fetch(`${baseURL}/test-exception/123`);
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ statusCode: 500, message: 'Internal server error' });

  const errorEvent = await errorEventPromise;

  expect(errorEvent.exception?.values).toHaveLength(1);
  expect(errorEvent.exception?.values?.[0]?.value).toBe('This is an exception with id 123');
  expect(errorEvent.exception?.values?.[0]?.mechanism).toEqual({
    handled: false,
    type: 'auto.http.nestjs.default_filter',
  });

  expect(errorEvent.request).toEqual({
    method: 'GET',
    cookies: {},
    headers: expect.any(Object),
    url: 'http://localhost:3030/test-exception/123',
  });

  expect(errorEvent.transaction).toEqual('GET /test-exception/:id');

  expect(errorEvent.contexts?.trace).toEqual({
    trace_id: expect.stringMatching(/[a-f0-9]{32}/),
    span_id: expect.stringMatching(/[a-f0-9]{16}/),
    parent_span_id: expect.stringMatching(/[a-f0-9]{16}/),
  });

  await fetch(`${baseURL}/flush`);
  await fetch(`${baseURL}/test-exception/after-123`);
  await nextErrorEventPromise;

  expect(errorEventCount).toBe(1);
});

test('Uses the parameterized route as transaction of an exception thrown in a guard', async ({ baseURL }) => {
  const errorEventPromise = waitForError(APP_NAME, event => {
    return !event.type && event.exception?.values?.[0]?.value === 'This is an exception in a guard with id 123';
  });

  const response = await fetch(`${baseURL}/test-guard-exception/123`);
  expect(response.status).toBe(500);

  expect((await errorEventPromise).transaction).toBe('GET /test-guard-exception/:id');
});

test('Does not send HttpExceptions to Sentry', async ({ baseURL }) => {
  let errorEventOccurred = false;

  waitForError(APP_NAME, event => {
    if (!event.type && event.exception?.values?.[0]?.value === 'This is an expected 400 exception with id 123') {
      errorEventOccurred = true;
    }

    return event?.transaction === 'GET /test-expected-400-exception/:id';
  });

  waitForError(APP_NAME, event => {
    if (!event.type && event.exception?.values?.[0]?.value === 'This is an expected 500 exception with id 123') {
      errorEventOccurred = true;
    }

    return event?.transaction === 'GET /test-expected-500-exception/:id';
  });

  // Waiting for each request's segment span is how this spec knows the request finished and
  // any error it would have produced had its chance to be sent.
  const spansPromise400 = collectStreamedSpansUntilSegment(APP_NAME, 'GET /test-expected-400-exception/:id');
  const spansPromise500 = collectStreamedSpansUntilSegment(APP_NAME, 'GET /test-expected-500-exception/:id');

  const response400 = await fetch(`${baseURL}/test-expected-400-exception/123`);
  expect(response400.status).toBe(400);

  const response500 = await fetch(`${baseURL}/test-expected-500-exception/123`);
  expect(response500.status).toBe(500);

  await spansPromise400;
  await spansPromise500;

  (await fetch(`${baseURL}/flush`)).text();

  expect(errorEventOccurred).toBe(false);
});

test('Does not send RpcExceptions to Sentry', async ({ baseURL }) => {
  let errorEventOccurred = false;

  waitForError(APP_NAME, event => {
    if (!event.type && event.exception?.values?.[0]?.value === 'This is an expected RPC exception with id 123') {
      errorEventOccurred = true;
    }

    return event?.transaction === 'GET /test-expected-rpc-exception/:id';
  });

  const spansPromise = collectStreamedSpansUntilSegment(APP_NAME, 'GET /test-expected-rpc-exception/:id');

  const response = await fetch(`${baseURL}/test-expected-rpc-exception/123`);
  expect(response.status).toBe(500);

  await spansPromise;

  (await fetch(`${baseURL}/flush`)).text();

  expect(errorEventOccurred).toBe(false);
});

test('Global exception filter registered in main module is applied and exception is not sent to Sentry', async ({
  baseURL,
}) => {
  let errorEventOccurred = false;

  waitForError(APP_NAME, event => {
    if (!event.type && event.exception?.values?.[0]?.value === 'Example exception was handled by global filter!') {
      errorEventOccurred = true;
    }

    return event?.transaction === 'GET /example-exception-global-filter';
  });

  const spansPromise = collectStreamedSpansUntilSegment(APP_NAME, 'GET /example-exception-global-filter');

  const response = await fetch(`${baseURL}/example-exception-global-filter`);
  const responseBody = await response.json();

  expect(response.status).toBe(400);
  expect(responseBody).toEqual({
    statusCode: 400,
    timestamp: expect.any(String),
    path: '/example-exception-global-filter',
    message: 'Example exception was handled by global filter!',
  });

  await spansPromise;

  (await fetch(`${baseURL}/flush`)).text();

  expect(errorEventOccurred).toBe(false);
});

test('Sends exception to Sentry if a catch-all filter handles it', async ({ baseURL }) => {
  const errorEventPromise = waitForError(APP_NAME, event => {
    return !event.type && event.exception?.values?.[0]?.value === 'This is an exception handled by a catch-all filter';
  });

  const response = await fetch(`${baseURL}/example-exception-catch-all-filter`);
  expect(response.status).toBe(501);

  const errorEvent = await errorEventPromise;

  expect(errorEvent.exception?.values).toHaveLength(1);
  expect(errorEvent.exception?.values?.[0]?.mechanism).toEqual({
    handled: false,
    type: 'auto.middleware.nestjs.exception_filter',
  });
  expect(errorEvent.transaction).toBe('GET /example-exception-catch-all-filter');
});

[
  {
    status: 302,
    route: 'example-redirect-catch-all-filter',
    message: 'This is a redirect error handled by a catch-all filter',
  },
  {
    status: 404,
    route: 'example-not-found-catch-all-filter',
    message: 'This is a not found error handled by a catch-all filter',
  },
].forEach(({ status, route, message }) => {
  test(`Does not send errors to Sentry that a catch-all filter answers with a ${status} status`, async ({
    baseURL,
  }) => {
    let errorEventCount = 0;

    const nextErrorPromise = waitForError(APP_NAME, event => {
      const value = event.exception?.values?.[0]?.value;
      if (value === message) {
        errorEventCount++;
      }
      return value === `This is an exception with id after-${status}-answer`;
    });

    const response = await fetch(`${baseURL}/${route}`, { redirect: 'manual' });
    expect(response.status).toBe(status);

    await fetch(`${baseURL}/flush`);
    await fetch(`${baseURL}/test-exception/after-${status}-answer`);
    await nextErrorPromise;

    expect(errorEventCount).toBe(0);
  });
});

test('Sends only the event that a catch-all filter captures itself', async ({ baseURL }) => {
  const capturedEvents: { eventId?: string; feature?: unknown }[] = [];

  const nextErrorPromise = waitForError(APP_NAME, event => {
    const value = event.exception?.values?.[0]?.value;
    if (value === 'This is an exception captured by a catch-all filter') {
      capturedEvents.push({ eventId: event.event_id, feature: event.tags?.feature });
    }
    return value === 'This is an exception with id after-captured-exception';
  });

  const response = await fetch(`${baseURL}/example-exception-capturing-filter`);
  const { eventId } = await response.json();

  await fetch(`${baseURL}/flush`);
  await fetch(`${baseURL}/test-exception/after-captured-exception`);
  await nextErrorPromise;

  expect(capturedEvents).toEqual([{ eventId, feature: 'checkout' }]);
});

test('Sends a thrown string to Sentry only once when a catch-all filter extends another catch-all filter', async ({
  baseURL,
}) => {
  const mechanismTypes: (string | undefined)[] = [];

  const nextErrorPromise = waitForError(APP_NAME, event => {
    const exception = event.exception?.values?.[0];
    if (exception?.value === 'This is a string handled by two catch-all filters') {
      mechanismTypes.push(exception.mechanism?.type);
    }
    return exception?.value === 'This is an exception with id after-child-filter';
  });

  const response = await fetch(`${baseURL}/example-string-child-catch-all-filter`);
  expect(response.status).toBe(501);

  await fetch(`${baseURL}/flush`);
  await fetch(`${baseURL}/test-exception/after-child-filter`);
  await nextErrorPromise;

  expect(mechanismTypes).toEqual(['auto.middleware.nestjs.exception_filter']);
});

test('Local exception filter registered in main module is applied and exception is not sent to Sentry', async ({
  baseURL,
}) => {
  let errorEventOccurred = false;

  waitForError(APP_NAME, event => {
    if (!event.type && event.exception?.values?.[0]?.value === 'Example exception was handled by local filter!') {
      errorEventOccurred = true;
    }

    return event?.transaction === 'GET /example-exception-local-filter';
  });

  const spansPromise = collectStreamedSpansUntilSegment(APP_NAME, 'GET /example-exception-local-filter');

  const response = await fetch(`${baseURL}/example-exception-local-filter`);
  const responseBody = await response.json();

  expect(response.status).toBe(400);
  expect(responseBody).toEqual({
    statusCode: 400,
    timestamp: expect.any(String),
    path: '/example-exception-local-filter',
    message: 'Example exception was handled by local filter!',
  });

  await spansPromise;

  (await fetch(`${baseURL}/flush`)).text();

  expect(errorEventOccurred).toBe(false);
});
