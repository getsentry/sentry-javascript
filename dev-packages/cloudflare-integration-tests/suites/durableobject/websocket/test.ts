import type { Event } from '@sentry/core';
import { expect, it, onTestFinished } from 'vitest';
import { createRunner } from '../../../runner';

it('captures errors thrown by webSocketMessage', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .ignore('span')
    .expect(envelope => {
      const event = envelope[1][0][1] as Event;
      expect(event.exception?.values?.[0]?.value).toBe('Test error from webSocketMessage');
      expect(event.exception?.values?.[0]?.mechanism).toEqual({
        type: 'auto.faas.cloudflare.durable_object',
        handled: false,
      });
    })
    .start(signal);

  await runner.makeRequest('get', '/');
  const socket = new WebSocket(`ws://localhost:${await runner.getPort()}/ws`);
  onTestFinished(() => socket.close());
  socket.addEventListener('open', () => socket.send('throw'));

  await runner.completed();
});

it('captures errors thrown by webSocketClose', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .ignore('span')
    .expect(envelope => {
      const event = envelope[1][0][1] as Event;
      expect(event.exception?.values?.[0]?.value).toBe('Test error from webSocketClose');
      expect(event.exception?.values?.[0]?.mechanism).toEqual({
        type: 'auto.faas.cloudflare.durable_object',
        handled: false,
      });
    })
    .start(signal);

  await runner.makeRequest('get', '/');
  const socket = new WebSocket(`ws://localhost:${await runner.getPort()}/ws`);
  socket.addEventListener('open', () => {
    socket.send('throw-on-close');
    socket.close();
  });

  await runner.completed();
});
