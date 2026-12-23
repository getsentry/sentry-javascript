import { expect, test } from '@playwright/test';
import { waitForError } from '@sentry-internal/test-utils';

test('Captures manually reported error in microservice handler', async ({ baseURL }) => {
  const errorEventPromise = waitForError('nestjs-microservices', event => {
    return !event.type && event.exception?.values?.[0]?.value === 'Manually captured microservice error';
  });

  await fetch(`${baseURL}/test-microservice-manual-capture`);

  const errorEvent = await errorEventPromise;

  expect(errorEvent.exception?.values).toHaveLength(1);
  expect(errorEvent.exception?.values?.[0]?.value).toBe('Manually captured microservice error');
});

test('Captures an unhandled exception in a microservice handler once', async ({ baseURL }) => {
  const mechanisms: unknown[] = [];

  const nextErrorPromise = waitForError('nestjs-microservices', event => {
    const exception = event.exception?.values?.[0];
    if (exception?.value === 'Microservice exception with id 123') {
      mechanisms.push(exception.mechanism);
    }
    return exception?.value === 'Microservice exception with id after-123';
  });

  await fetch(`${baseURL}/test-microservice-exception/123`);

  await fetch(`${baseURL}/flush`);
  await fetch(`${baseURL}/test-microservice-exception/after-123`);
  await nextErrorPromise;

  expect(mechanisms).toEqual([{ handled: false, type: 'auto.rpc.nestjs.default_filter' }]);
});

test('Does not capture an RpcException thrown in a microservice handler', async ({ baseURL }) => {
  let rpcExceptionCaptured = false;

  const nextErrorPromise = waitForError('nestjs-microservices', event => {
    const value = event.exception?.values?.[0]?.value;
    if (value === 'Expected RPC exception with id 123') {
      rpcExceptionCaptured = true;
    }
    return value === 'Microservice exception with id after-rpc-exception';
  });

  const response = await fetch(`${baseURL}/test-microservice-rpc-exception/123`);
  expect(await response.json()).toEqual({
    errorReply: { status: 'error', message: 'Expected RPC exception with id 123' },
  });

  await fetch(`${baseURL}/flush`);
  await fetch(`${baseURL}/test-microservice-exception/after-rpc-exception`);
  await nextErrorPromise;

  expect(rpcExceptionCaptured).toBe(false);
});
