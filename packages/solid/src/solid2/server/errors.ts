import { captureException } from '@sentry/core';
import { configureServerErrors } from '@solidjs/web';
import type { DefinedIntegration, IntegrationFn } from '@sentry/core';

const INTEGRATION_NAME = 'SolidServerErrors';

const _solidServerErrorsIntegration = (() => {
  return {
    name: INTEGRATION_NAME,
    setup() {
      configureServerErrors({
        // Returns nothing, so Solid's default policy decides what the client receives in place of the error.
        onError(error, { kind, handling, boundary, functionId, ownerPath, boundaryPath }) {
          captureException(error, {
            mechanism: {
              type: 'auto.function.solid.server',
              handled: handling !== 'failed',
              data: { kind, handling },
            },
            captureContext: {
              contexts: {
                solid: {
                  kind,
                  handling,
                  boundary,
                  function_id: functionId,
                  owner_path: ownerPath,
                  boundary_path: boundaryPath,
                },
              },
            },
          });
        },
      });
    },
  };
}) satisfies IntegrationFn;

/**
 * Captures errors that Solid's server runtime handles or fails on: a rendered `<Errored>` fallback,
 * a failed server function and a failed request.
 */
export const solidServerErrorsIntegration: DefinedIntegration<typeof _solidServerErrorsIntegration> =
  _solidServerErrorsIntegration;
