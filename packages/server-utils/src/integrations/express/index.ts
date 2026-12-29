import * as diagnosticsChannel from '../../utils/diagnosticsChannel';
import type { IntegrationFn } from '@sentry/core';
import { defineIntegration } from '@sentry/core';
import { expressModuleNames } from '../../orchestrion/config/express';
import { invokeOrchestrionInstrumentation } from '../../orchestrion/instrumentation';
import type { ExpressIntegrationOptions } from './types';
import { instrumentExpress } from './instrumentation';

// NOTE: this uses the same name as the OTel integration by design.
// When enabled, the OTel 'Express' integration is omitted from the default set.
const INTEGRATION_NAME = 'Express' as const;

const _expressIntegration = ((options: ExpressIntegrationOptions = {}) => {
  return {
    name: INTEGRATION_NAME,
    setup(client) {
      invokeOrchestrionInstrumentation(client, expressModuleNames, instrumentExpress, [
        options,
        diagnosticsChannel.tracingChannel,
      ]);
    },
  };
}) satisfies IntegrationFn;

/**
 * Adds tracing for Express (`express` >=4.6 <6), so middleware and route handlers show up in traces and transactions are
 * named after the matched route. Use `setupExpressErrorHandler` to capture errors. Requires the Sentry runtime hook
 * (`--import`) or a Sentry bundler plugin.
 */
export const expressIntegration = /* @__PURE__ */ defineIntegration(_expressIntegration);
