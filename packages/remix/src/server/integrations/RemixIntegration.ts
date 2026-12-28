import type { InstrumentedIntegrationName, IntegrationFn } from '@sentry/core';
import { defineIntegration, getClient } from '@sentry/core';
import { instrumentRemix } from './tracing-channel';
import { resolveFormDataCapture } from '../../utils/formData';

const INTEGRATION_NAME = 'Remix' as const satisfies InstrumentedIntegrationName;

const _remixIntegration = (() => {
  return {
    name: INTEGRATION_NAME,
    setupOnce() {
      instrumentRemix(resolveFormDataCapture(getClient()));
    },
  };
}) satisfies IntegrationFn;

/**
 * Adds tracing for server-side Remix 2 requests, loaders and actions.
 */
export const remixIntegration = defineIntegration(_remixIntegration);
