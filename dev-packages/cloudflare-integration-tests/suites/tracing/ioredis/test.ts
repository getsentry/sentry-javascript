import { once } from 'node:events';
import type { AddressInfo, Socket } from 'node:net';
import { createServer } from 'node:net';
import { DB_QUERY_TEXT } from '@sentry/conventions/attributes';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createRunner } from '../../../runner';

it('rejects a command that fails on the connection of another request', async ({ signal }) => {
  const readyChecks: Socket[] = [];
  const redisServer = createServer(socket => {
    // workerd resets the connection when it stops.
    socket.on('error', () => {});
    socket.on('data', chunk => {
      for (const command of chunk
        .toString()
        .split(/^\*\d+\r\n/m)
        .slice(1)) {
        const [, name, , key] = command.split('\r\n');
        if (name === 'info') {
          readyChecks.push(socket);
        } else {
          socket.write(name === 'incr' ? `-ERR cannot increment ${key}\r\n` : '+OK\r\n');
        }
      }
    });
  });

  redisServer.listen(0, '127.0.0.1');
  onTestFinished(() => void redisServer.close());

  await once(redisServer, 'listening');

  const runner = createRunner(__dirname)
    .withWranglerArgs('--var', `REDIS_PORT:${(redisServer.address() as AddressInfo).port}`)
    .start(signal);

  const visitSpans = runner.collectStreamedSpans(spans =>
    spans.some(span => span.attributes[DB_QUERY_TEXT]?.value === 'incr visits'),
  );

  await runner.makeRequest('get', '/health');

  const url = `http://localhost:${await runner.getPort()}`;
  const profileResponse = fetch(`${url}/profile`);

  await vi.waitFor(() => expect(readyChecks).toHaveLength(1), { timeout: 10_000 });

  // ioredis queues this command until the connection of the first request is ready.
  const visitsResponse = fetch(`${url}/visits`, { method: 'POST' });

  await vi.waitFor(async () => expect(await runner.makeRequest('get', '/health')).toEqual({ pendingVisits: 1 }), {
    timeout: 10_000,
  });

  readyChecks[0]?.write('$9\r\nloading:0\r\n');

  expect(await (await profileResponse).text()).toBe('{"profile":"OK"}');
  expect(await (await visitsResponse).text()).toBe('{"error":"ERR cannot increment visits"}');

  const commandSpan = (await visitSpans).find(span => span.attributes[DB_QUERY_TEXT]?.value === 'incr visits');

  expect(commandSpan?.status).toBe('error');
});
