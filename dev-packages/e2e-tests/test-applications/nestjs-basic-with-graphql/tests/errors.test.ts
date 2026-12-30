import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment, waitForError } from '@sentry-internal/test-utils';

const APP_NAME = 'nestjs-basic-with-graphql';

test('Sends exception to Sentry', async ({ baseURL }) => {
  const errorEventPromise = waitForError(APP_NAME, event => {
    return !event.type && event.exception?.values?.[0]?.value === 'This is an exception with id 123';
  });

  const response = await fetch(`${baseURL}/test-exception/123`);
  expect(response.status).toBe(500);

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

test('Sends graphql exception to Sentry', async ({ baseURL }) => {
  const errorEventPromise = waitForError(APP_NAME, event => {
    return !event.type && event.exception?.values?.[0]?.value === 'This is an exception!';
  });

  const response = await fetch(`${baseURL}/graphql`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query: `query { error }`,
    }),
  });

  const json_response = await response.json();
  const errorEvent = await errorEventPromise;

  expect(json_response?.errors[0]).toEqual({
    message: 'This is an exception!',
    locations: expect.any(Array),
    path: ['error'],
    extensions: {
      code: 'INTERNAL_SERVER_ERROR',
      stacktrace: expect.any(Array),
    },
  });

  expect(errorEvent.exception?.values).toHaveLength(1);
  expect(errorEvent.exception?.values?.[0]?.value).toBe('This is an exception!');

  expect(errorEvent.exception?.values?.[0]?.mechanism).toEqual({
    handled: false,
    type: 'auto.graphql.nestjs.default_filter',
    data: { context_type: 'graphql' },
  });

  expect(errorEvent.request).toEqual({
    method: 'POST',
    cookies: {},
    data: '{"query":"query { error }"}',
    headers: expect.any(Object),
    url: 'http://localhost:3030/graphql',
  });

  expect(errorEvent.transaction).toEqual('POST /graphql');

  expect(errorEvent.contexts?.trace).toEqual({
    trace_id: expect.stringMatching(/[a-f0-9]{32}/),
    span_id: expect.stringMatching(/[a-f0-9]{16}/),
    parent_span_id: expect.stringMatching(/[a-f0-9]{16}/),
  });
});

test('Does not send an HttpException thrown in a resolver to Sentry', async ({ baseURL }) => {
  const errorValues: (string | undefined)[] = [];

  const nextErrorPromise = waitForError(APP_NAME, event => {
    const value = event.exception?.values?.[0]?.value;
    errorValues.push(value);
    return value === 'This is an exception with id after-expected-graphql-error';
  });

  const response = await fetch(`${baseURL}/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'query { expectedError }' }),
  });
  const json = await response.json();
  expect(json?.errors[0]?.message).toBe('This is an expected exception!');

  await fetch(`${baseURL}/test-exception/after-expected-graphql-error`);
  await nextErrorPromise;

  expect(errorValues).toEqual(['This is an exception with id after-expected-graphql-error']);
});

[
  {
    filter: 'a catch-all filter',
    query: 'stringError',
    thrownString: 'This is a thrown string',
    mechanismType: 'auto.middleware.nestjs.exception_filter',
  },
  {
    filter: 'a catch-all filter with @SentryExceptionCaptured()',
    query: 'capturedStringError',
    thrownString: 'This is a captured string',
    mechanismType: 'auto.function.nestjs.exception_captured',
  },
].forEach(({ filter, query, thrownString, mechanismType }) => {
  test(`Sends a thrown string to Sentry only once when ${filter} returns nothing`, async ({ baseURL }) => {
    const mechanismTypes: (string | undefined)[] = [];

    const nextErrorPromise = waitForError(APP_NAME, event => {
      const exception = event.exception?.values?.[0];
      if (exception?.value === thrownString) {
        mechanismTypes.push(exception.mechanism?.type);
      }
      return exception?.value === `This is an exception with id after-${query}`;
    });

    const response = await fetch(`${baseURL}/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: `query { ${query} }` }),
    });
    const json = await response.json();
    expect(json?.errors).toHaveLength(1);

    await fetch(`${baseURL}/flush`);
    await fetch(`${baseURL}/test-exception/after-${query}`);
    await nextErrorPromise;

    expect(mechanismTypes).toEqual([mechanismType]);
  });
});
