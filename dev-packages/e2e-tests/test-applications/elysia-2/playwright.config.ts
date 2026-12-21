import { getPlaywrightConfig } from '@sentry-internal/test-utils';

const runtime = process.env.RUNTIME === 'bun' ? 'bun' : 'node';
const entry = process.env.ELYSIA_AOT ? 'dist/app.js' : `src/entry.${runtime}.ts`;

export default getPlaywrightConfig({ startCommand: `${runtime} ${entry}` });
