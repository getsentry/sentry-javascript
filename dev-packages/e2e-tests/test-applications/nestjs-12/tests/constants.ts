import { getRuntime } from '@sentry-internal/test-utils';

export const RUNTIME = getRuntime();

// `@nestjs/platform-node` runs on `node:http` directly, so there are no Express spans.
export const IS_PLATFORM_NODE = process.env.NEST_ADAPTER === 'node';

// Bun, Deno and Cloudflare init their runtime's own SDK, but
// `nestIntegration()` sets the NestJS SDK name.
export const SDK_NAME = 'sentry.javascript.nestjs';
