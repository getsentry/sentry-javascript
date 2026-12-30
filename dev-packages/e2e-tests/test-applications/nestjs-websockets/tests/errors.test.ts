import { expect, test } from '@playwright/test';
import { waitForError } from '@sentry-internal/test-utils';
import { io } from 'socket.io-client';

test('Captures manually reported error in WebSocket gateway handler', async ({ baseURL }) => {
  const errorPromise = waitForError('nestjs-websockets', event => {
    return event.exception?.values?.[0]?.value === 'Manually captured WebSocket error';
  });

  const socket = io(baseURL!);
  await new Promise<void>(resolve => socket.on('connect', resolve));

  socket.emit('test-manual-capture', {});

  const error = await errorPromise;

  expect(error.exception?.values?.[0]).toMatchObject({
    type: 'Error',
    value: 'Manually captured WebSocket error',
  });

  socket.disconnect();
});

test('Automatically captures unexpected errors in WebSocket gateway handlers', async ({ baseURL }) => {
  const errorPromise = waitForError('nestjs-websockets', event => {
    return event.exception?.values?.[0]?.value === 'This is an exception in a WebSocket handler';
  });

  const socket = io(baseURL!);
  await new Promise<void>(resolve => socket.on('connect', resolve));

  socket.emit('test-exception', {});

  const error = await errorPromise;

  expect(error.exception?.values).toHaveLength(1);
  expect(error.exception?.values?.[0]?.type).toBe('Error');
  expect(error.exception?.values?.[0]?.value).toBe('This is an exception in a WebSocket handler');
  expect(error.exception?.values?.[0]?.mechanism).toEqual({
    handled: false,
    type: 'auto.websocket.nestjs.default_filter',
  });

  socket.disconnect();
});

// The hook on the WebSocket default filter gets no host, so only the exception shows the SDK that the filter reports it.
test('Sends an error to Sentry once if a catch-all filter gives it to super.catch()', async ({ baseURL }) => {
  const errorPromise = waitForError('nestjs-websockets', event => {
    return event.exception?.values?.[0]?.value === 'This is an exception handled by a WebSocket catch-all filter';
  });

  const socket = io(baseURL!);
  await new Promise<void>(resolve => socket.on('connect', resolve));

  socket.emit('test-exception-catch-all-filter', {});

  const error = await errorPromise;

  expect(error.exception?.values).toHaveLength(1);
  expect(error.exception?.values?.[0]?.mechanism).toEqual({
    handled: false,
    type: 'auto.middleware.nestjs.exception_filter',
  });

  socket.disconnect();
});

test('Captures an unexpected error in a context that is not HTTP, RPC or WebSocket', async ({ baseURL }) => {
  const errorPromise = waitForError('nestjs-websockets', event => {
    return event.exception?.values?.[0]?.value === 'This is an exception in an external context';
  });

  const response = await fetch(`${baseURL}/test-external-context-exception`);
  expect(await response.json()).toEqual({ toolError: 'This is an exception in an external context' });

  const error = await errorPromise;

  expect(error.exception?.values?.[0]?.mechanism).toEqual({
    handled: false,
    type: 'auto.function.nestjs.default_filter',
    data: { context_type: 'necord' },
  });
});

// There is no good mechanism to verify that an event was NOT sent to Sentry.
// The idea here is that we first send a message that triggers an expected exception which won't be auto-captured,
// and then send a message that triggers a manually captured error which will be sent to Sentry.
// If the manually captured error arrives, we can deduce that the first exception was not sent,
// because Socket.IO guarantees message ordering: https://socket.io/docs/v4/delivery-guarantees
test('Does not automatically capture expected WebSocket exceptions', async ({ baseURL }) => {
  let errorEventOccurred = false;

  waitForError('nestjs-websockets', event => {
    if (!event.type && event.exception?.values?.[0]?.value === 'Expected WebSocket exception') {
      errorEventOccurred = true;
    }

    return false;
  });

  const manualCapturePromise = waitForError('nestjs-websockets', event => {
    return event.exception?.values?.[0]?.value === 'Manually captured WebSocket error';
  });

  const socket = io(baseURL!);
  await new Promise<void>(resolve => socket.on('connect', resolve));

  socket.emit('test-ws-exception', {});
  socket.emit('test-manual-capture', {});
  await manualCapturePromise;

  expect(errorEventOccurred).toBe(false);

  socket.disconnect();
});

// The marker is a different error than in the test above, because the SDK drops an event that repeats the previous one.
// One listener sees the events in the order of their arrival. With two listeners, the marker can resolve first.
test('Does not automatically capture a subclass of IntrinsicException', async ({ baseURL }) => {
  let errorEventOccurred = false;

  const markerPromise = waitForError('nestjs-websockets', event => {
    const value = event.exception?.values?.[0]?.value;
    if (value === 'Expected intrinsic exception') {
      errorEventOccurred = true;
    }

    return value === 'This is an exception in a WebSocket handler';
  });

  const socket = io(baseURL!);
  await new Promise<void>(resolve => socket.on('connect', resolve));

  socket.emit('test-intrinsic-exception', {});
  socket.emit('test-exception', {});
  await markerPromise;

  expect(errorEventOccurred).toBe(false);

  socket.disconnect();
});
