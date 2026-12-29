import type { RequestEventData } from '@sentry/core';
import { captureException, filterCollectedUrl, headersToDict, withScope } from '@sentry/core';
import { isPrerenderControlFlowError } from '../nextNavigationErrorUtils';
import { flushSafelyWithTimeout, waitUntil } from './utils/responseEnd';

type RequestInfo = {
  path: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
};

type ErrorContext = {
  routerKind: string; // 'Pages Router' | 'App Router'
  routePath: string;
  routeType: string; // 'render' | 'route' | 'middleware'
};

/**
 * Reports errors passed to the the Next.js `onRequestError` instrumentation hook.
 */
export function captureRequestError(error: unknown, request: RequestInfo, errorContext: ErrorContext): void {
  if (isPrerenderControlFlowError(error)) {
    return;
  }

  withScope(scope => {
    scope.setSDKProcessingMetadata({
      normalizedRequest: {
        headers: headersToDict(request.headers),
        method: request.method,
      } satisfies RequestEventData,
    });

    scope.setContext('nextjs', {
      request_path: filterCollectedUrl(request.path, scope.getClient()),
      router_kind: errorContext.routerKind,
      router_path: errorContext.routePath,
      route_type: errorContext.routeType,
    });

    // oxlint-disable-next-line sdk/no-transaction-name-on-current-scope -- only names this error
    scope.setTransactionName(`${request.method} ${errorContext.routePath}`);

    captureException(error, {
      mechanism: {
        handled: false,
        type: 'auto.function.nextjs.on_request_error',
      },
    });

    waitUntil(flushSafelyWithTimeout());
  });
}
