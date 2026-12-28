/**
 * Browser-specific utilities for Sentry SDKs
 *
 * @module
 */

export {
  startSpan,
  startInactiveSpan,
  startSpanManual,
  // oxlint-disable-next-line sdk/no-internal-prefix-exports
  _INTERNAL_ensureBrowserSpanStreaming,
} from './tracing/browserSpanApi';

export { startIdleSpan } from './tracing/idleSpan';
// oxlint-disable-next-line sdk/no-internal-prefix-exports
export { _INTERNAL_withCacheOrigin } from './utils/cacheOrigin';

export type { XhrBreadcrumbData, XhrBreadcrumbHint } from './types/breadcrumb';
export type { BrowserClientReplayOptions } from './types/browseroptions';
