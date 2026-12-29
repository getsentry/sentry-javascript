import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, expect, test } from 'vitest';
import { cleanupChildProcesses, createRunner } from '../../../utils/runner';

afterAll(() => {
  cleanupChildProcesses();
});

test('exits when the DSN rate limits client reports and Spotlight is on', async () => {
  const spotlightClientReports: string[] = [];
  const server = createServer(async (req, res) => {
    const body = (await req.toArray()).join('');
    if (req.url === '/stream') {
      if (body.includes('"type":"client_report"')) {
        spotlightClientReports.push(body);
      }
      res.end();
    } else {
      res.writeHead(429, { 'Retry-After': '60' }).end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, resolve));
  const host = `localhost:${(server.address() as AddressInfo).port}`;

  await createRunner(__dirname, 'scenario.ts')
    .withEnv({ SENTRY_DSN: `http://public@${host}/1337`, SENTRY_SPOTLIGHT: `http://${host}/stream` })
    .ensureNoErrorOutput()
    .start()
    .completed();
  server.close();

  expect(spotlightClientReports).toHaveLength(1);
  expect(spotlightClientReports[0]).toContain('{"reason":"ratelimit_backoff","category":"error","quantity":1}');
});
