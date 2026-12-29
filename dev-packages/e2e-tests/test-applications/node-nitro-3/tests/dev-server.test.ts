import { spawn } from 'node:child_process';
import { expect, test } from '@playwright/test';

// `nitro dev` runs on Node, also in an app for Bun or Deno, whose Sentry SDK may not work there.
test('`nitro dev` starts and serves requests', async () => {
  test.skip(process.env.TEST_ENV !== 'production', 'The development variants already run a dev server');

  const server = spawn('node_modules/.bin/nitro', ['dev', '--port', '3033'], {
    env: { ...process.env, NITRO_BUILDER: 'rolldown' },
    stdio: 'ignore',
  });

  try {
    await expect(async () => {
      const response = await fetch('http://localhost:3033/api/test-static');
      expect(response.status).toBe(200);
    }).toPass({ timeout: 20_000 });
  } finally {
    server.kill();
  }
});
