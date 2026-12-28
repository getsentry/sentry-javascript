import { getRuntime } from '@sentry-internal/test-utils';

export const RUNTIME = getRuntime();

export const APP_NAME = 'void';

// The build flavor that keeps the entry of an existing Worker (`cloudflare.main`). It is not a runtime.
export const EXISTING_WORKER = !!process.env.EXISTING_WORKER;
