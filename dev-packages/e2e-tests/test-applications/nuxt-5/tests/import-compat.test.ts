import { spawn } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { RUNTIME } from './runtime';

test.skip(RUNTIME !== 'node', 'Node only: the `nuxt-4` app tests the preload flags of the other runtimes');

const PORT = '3082';

async function waitForServer(): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      await fetch(`http://localhost:${PORT}/`);
      return;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  }
}

test('skips the second init when a preload already initialized the SDK', async () => {
  const server = spawn('node', ['--import', './instrument-preload.mjs', '.output/server/index.mjs'], {
    env: { ...process.env, PORT },
  });

  let output = '';
  server.stdout.on('data', chunk => (output += chunk));
  server.stderr.on('data', chunk => (output += chunk));

  try {
    await waitForServer();

    const spanPromise = waitForStreamedSpan(
      'nuxt-5',
      span => span.is_segment === true && span.attributes['url.path']?.value === '/test-param/8282',
    );

    const response = await fetch(`http://localhost:${PORT}/test-param/8282`);
    expect(response.status).toBe(200);

    // The preload-created client stays active and still delivers events.
    const span = await spanPromise;
    expect(getSpanOp(span)).toBe('http.server');
    expect(output).toContain('already initialized');
  } finally {
    server.kill();
  }
});
