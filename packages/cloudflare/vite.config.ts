import { defineConfig } from 'vitest/config';
import baseConfig from '../../vite/vite.config';

export default defineConfig({
  ...baseConfig,
  // Resolve `@sentry/*` like workerd does.
  ssr: { resolve: { conditions: ['workerd', 'worker'] } },
  test: {
    ...baseConfig.test,
    typecheck: {
      enabled: true,
      tsconfig: './tsconfig.test.json',
      ignoreSourceErrors: true,
    },
  },
});
