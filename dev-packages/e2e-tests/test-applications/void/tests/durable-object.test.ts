import { expect, test } from '@playwright/test';
import { getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { SENTRY_ORIGIN, URL_PATH } from '@sentry/conventions/attributes';
import { HTTP_SERVER, RPC, WEBSOCKET } from '@sentry/conventions/op';
import { APP_NAME, RUNTIME } from './constants';

test.skip(RUNTIME !== 'cloudflare', 'Void has Durable Objects only on Cloudflare');

// Void exports the class as `export const NativeCounterDurableObject = <definition>.class` in the entry it generates.
test('sends an rpc span for a Durable Object call in the trace of the request', async ({ baseURL }) => {
  const requestSpanPromise = waitForStreamedSpan(
    APP_NAME,
    span =>
      span.is_segment === true &&
      getSpanOp(span) === HTTP_SERVER &&
      span.attributes[URL_PATH]?.value === '/api/native-counter',
  );
  const rpcSpanPromise = waitForStreamedSpan(APP_NAME, span => getSpanOp(span) === RPC && span.name === 'increment');

  const response = await fetch(`${baseURL}/api/native-counter`);
  expect(response.status).toBe(200);

  const [requestSpan, rpcSpan] = await Promise.all([requestSpanPromise, rpcSpanPromise]);

  expect(rpcSpan.trace_id).toBe(requestSpan.trace_id);
});

test('sends the trace of the request, not of the Durable Object, with HTML from a Durable Object', async ({
  baseURL,
}) => {
  const requestSpanPromise = waitForStreamedSpan(
    APP_NAME,
    span =>
      span.is_segment === true &&
      getSpanOp(span) === HTTP_SERVER &&
      span.attributes[URL_PATH]?.value === '/api/object-page',
  );

  const response = await fetch(`${baseURL}/api/object-page`);

  const requestSpan = await requestSpanPromise;
  expect(response.headers.get('server-timing')).toContain(`${requestSpan.trace_id}-${requestSpan.span_id}-1`);
});

// Void runs a WebSocket route in a Durable Object, which it exports as
// `export const WsEchoWs = __createWebSocketDurableObject(...)` in the entry it generates.
test('sends a websocket span for a message to a WebSocket route', async ({ baseURL }) => {
  const messageSpanPromise = waitForStreamedSpan(
    APP_NAME,
    span => getSpanOp(span) === WEBSOCKET && span.name === 'webSocketMessage',
  );

  const socket = new WebSocket(`${baseURL!.replace(/^http/, 'ws')}/ws/echo`);
  const reply = new Promise<string>((resolve, reject) => {
    socket.addEventListener('message', event => resolve(String(event.data)));
    socket.addEventListener('error', () => reject(new Error('The WebSocket connection failed')));
  });
  socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'ping' })));

  expect(JSON.parse(await reply)).toEqual({ type: 'echo' });
  socket.close();

  const messageSpan = await messageSpanPromise;
  expect(messageSpan.attributes[SENTRY_ORIGIN]?.value).toBe('auto.faas.cloudflare.durable_object');
});
