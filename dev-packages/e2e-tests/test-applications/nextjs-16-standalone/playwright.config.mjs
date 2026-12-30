import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { getPlaywrightConfig, getRuntime } from '@sentry-internal/test-utils';
const testEnv = process.env.TEST_ENV;

if (testEnv !== 'production') {
  throw new Error(`Unknown test env: ${testEnv} - the standalone output only exists for production builds`);
}

// Bun starts a copy outside the app, like a deployment does. Inside the app, Bun would find packages that the
// standalone output is missing in the `node_modules` of the app.
const bunServerDir = join(tmpdir(), `${basename(process.cwd())}-server`);

const config = getPlaywrightConfig({
  startCommand:
    getRuntime() === 'bun'
      ? `rm -rf ${bunServerDir} && cp -a .next/standalone ${bunServerDir} && cd ${bunServerDir} && PORT=3030 bun server.js`
      : 'PORT=3030 node .next/standalone/server.js',
});

export default config;
