import { getPlaywrightConfig } from '@sentry-internal/test-utils';

export default getPlaywrightConfig({ startCommand: 'pnpm start', port: 3030 });
