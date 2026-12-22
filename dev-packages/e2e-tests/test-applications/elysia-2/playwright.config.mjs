import { getPlaywrightConfig } from '@sentry-internal/test-utils';

const runtime = process.env.RUNTIME === 'bun' ? 'bun' : 'node';

export default getPlaywrightConfig({ startCommand: `${runtime} src/entry.${runtime}.ts` });
