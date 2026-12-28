import { getPlaywrightConfig } from '@sentry-internal/test-utils';

export default getPlaywrightConfig({
  port: 4173,
  startCommand: 'pnpm preview',
});
