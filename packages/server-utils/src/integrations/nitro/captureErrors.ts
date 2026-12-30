import type { Integration } from '@sentry/core';
import { captureException, debug, getClient, isAlreadyCaptured, parseStringToURLObject, withScope } from '@sentry/core';
import { flushIfServerless } from '@sentry/core/server';
import { DEBUG_BUILD } from '../../debug-build';
import type {
  NitroCapturedErrorContext,
  NitroShouldHandleError,
  NitroShouldHandleTaskError,
  NitroTaskEvent,
} from './nitroTypes';
import { defaultShouldHandleError, getParameterizedRoute, INTEGRATION_NAME, isH3HTTPError } from './utils';

/** The `nitroIntegration` instance, as the runtime plugin reads it from the client. */
export interface NitroIntegration extends Integration {
  getShouldHandleError?: () => NitroShouldHandleError | undefined;
  getShouldHandleTaskError?: () => NitroShouldHandleTaskError | undefined;
  isStorageEnabled?: () => boolean;
}

function extractErrorContext(errorContext: NitroCapturedErrorContext | undefined): Record<string, unknown> {
  const ctx: Record<string, unknown> = {};

  if (!errorContext) {
    return ctx;
  }

  if (errorContext.event) {
    ctx.method = errorContext.event.req.method;
    ctx.path = parseStringToURLObject(errorContext.event.req.url)?.pathname;
  }

  if (Array.isArray(errorContext.tags)) {
    ctx.tags = errorContext.tags;
  }

  return ctx;
}

/**
 * Captures an error passed to Nitro's `error` hook and sends it to Sentry, unless the `shouldHandleError` option of
 * `nitroIntegration` skips it.
 */
export async function captureNitroRequestError(
  error: unknown,
  errorContext?: NitroCapturedErrorContext,
): Promise<void> {
  const shouldHandleError =
    getClient()?.getIntegrationByName<NitroIntegration>(INTEGRATION_NAME)?.getShouldHandleError?.() ??
    defaultShouldHandleError;

  if (shouldHandleError === false || !shouldHandleError(error, errorContext ?? {})) {
    return;
  }

  // Nitro wraps errors thrown in handlers in an `HTTPError`, so an error the SDK already captured (for example in a
  // task) would be reported a second time through the wrapper.
  if (isH3HTTPError(error) && isAlreadyCaptured(error.cause)) {
    return;
  }

  const event = errorContext?.event;
  const route = event && getParameterizedRoute(event);

  withScope(scope => {
    // Not on the isolation scope: Nitro's internal `fetch` shares it, so the route of an internal request would stay
    // on it for the errors of the outer request.
    if (route) {
      // oxlint-disable-next-line sdk/no-transaction-name-on-current-scope -- only names this error
      scope.setTransactionName(`${event.req.method} ${route}`);
    }

    captureException(error, {
      captureContext: { contexts: { nitro: extractErrorContext(errorContext) } },
      mechanism: { handled: false, type: 'auto.function.nitro.captureErrorHook' },
    });
  });

  await flushIfServerless();
}

/**
 * Captures an error thrown by a Nitro task and sends it to Sentry, unless the `shouldHandleTaskError` option of
 * `nitroIntegration` skips it.
 */
export async function captureNitroTaskError(error: unknown, task: NitroTaskEvent): Promise<void> {
  const shouldHandleTaskError = getClient()
    ?.getIntegrationByName<NitroIntegration>(INTEGRATION_NAME)
    ?.getShouldHandleTaskError?.();

  if (
    shouldHandleTaskError === false ||
    (shouldHandleTaskError && !callShouldHandleTaskError(shouldHandleTaskError, error, task))
  ) {
    return;
  }

  captureException(error, {
    captureContext: { contexts: { nitro: { task: task.name } } },
    mechanism: { handled: false, type: 'auto.function.nitro.task' },
  });

  await flushIfServerless();
}

// This runs while the task's own error is being rethrown, so a throwing callback must not replace that error.
function callShouldHandleTaskError(
  shouldHandleTaskError: Exclude<NitroShouldHandleTaskError, false>,
  error: unknown,
  task: NitroTaskEvent,
): boolean {
  try {
    return shouldHandleTaskError(error, task);
  } catch (callbackError) {
    DEBUG_BUILD && debug.warn('`shouldHandleTaskError` threw, so the task error is captured anyway:', callbackError);
    return true;
  }
}
