import type { ClientOptions, Integration, RuntimeChannelInjectionOptions } from '@sentry/core';

/** The resolved client options that decide which packages the runtime hook transforms. */
export type RuntimeInjectionOptions = Pick<ClientOptions, 'tracesSampleRate' | 'tracesSampler'> & {
  integrations: Integration[];
  enableRuntimeChannelInjection?: boolean | RuntimeChannelInjectionOptions;
};
