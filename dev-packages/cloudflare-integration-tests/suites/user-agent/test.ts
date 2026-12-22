import { SDK_VERSION } from '@sentry/core';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { expect, it, onTestFinished } from 'vitest';
import { createRunner } from '../../runner';

it('sends a user-agent header with the SDK name and version', async ({ signal }) => {
  let resolveUserAgent: (userAgent: string | undefined) => void;
  const userAgent = new Promise<string | undefined>(resolve => {
    resolveUserAgent = resolve;
  });
  const server = createServer((req, res) => {
    resolveUserAgent(req.headers['user-agent']);
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.close();
  });

  const runner = createRunner(__dirname)
    .withServerUrl(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    .start(signal);
  await runner.makeRequest('get', '/', { expectError: true });

  expect(await userAgent).toBe(`sentry.javascript.cloudflare/${SDK_VERSION}`);
});
