/**
 * Server-only utilities for Sentry SDKs.
 *
 * @module
 */

export type { ServerRuntimeClientOptions } from './server-runtime-client';
export { ServerRuntimeClient } from './server-runtime-client';
export { resolveDataCollectionOptions } from './utils/data-collection/resolveDataCollectionOptions';
export type { TunnelRequestLike } from './utils/tunnel';
export { getServedTunnel, handleServedTunnelRequest, isServedTunnelRequest, isTunnelRequest } from './utils/tunnel';
export { httpServerHandlesTunnel, setNodeTunnelHandler } from './utils/tunnelStore';
export {
  forwardTunnelRequest,
  handleServedNodeTunnelRequest,
  pickForwardedHeaders,
  handleTunnelRequestIfMatched,
} from './utils/tunnelForward';
export { serveTunnelIntegration } from './integrations/serveTunnel';
export { resetTunnelDefaults, setTunnelDefaults } from './utils/tunnelDefaults';
export type { ServerRuntimeOptions } from './types/options';
export { trpcMiddleware } from './trpc';
export { wrapMcpServerWithSentry } from './integrations/mcp-server';
export { isNodeEnv, loadModule } from './utils/node';
export { filenameIsInApp, node, nodeStackLineParser } from './utils/node-stack-trace';
export { vercelWaitUntil } from './utils/vercelWaitUntil';
// oxlint-disable-next-line sdk/no-internal-prefix-exports
export { getReleaseMetaTag as _INTERNAL_getReleaseMetaTag } from './utils/meta';
export {
  // oxlint-disable-next-line sdk/no-internal-prefix-exports
  _INTERNAL_getCacheOriginMetaTags,
  // oxlint-disable-next-line sdk/no-internal-prefix-exports
  _INTERNAL_getRenderStart,
  // oxlint-disable-next-line sdk/no-internal-prefix-exports
  _INTERNAL_getRootSpanSentryTrace,
} from './utils/cacheOrigin';
export {
  // oxlint-disable-next-line sdk/no-internal-prefix-exports
  getReleaseFromCommitEnv as _INTERNAL_getReleaseFromCommitEnv,
  // oxlint-disable-next-line sdk/no-internal-prefix-exports
  readCommitEnvVar as _INTERNAL_readCommitEnvVar,
} from './utils/commitEnv';
export {
  flushIfServerless,
  // oxlint-disable-next-line sdk/no-internal-prefix-exports
  setScopeFlushedByRuntime as _INTERNAL_setScopeFlushedByRuntime,
} from './utils/flushIfServerless';
export { callFrameToStackFrame, watchdogTimer } from './utils/anr';
// oxlint-disable-next-line sdk/no-internal-prefix-exports
export { safeUnref as _INTERNAL_safeUnref } from './utils/timer';
export { patchHttpModuleClient } from './integrations/http/client-patch';
export { getHttpClientSubscriptions } from './integrations/http/client-subscriptions';
export { getHttpServerSubscriptions, isStaticAssetRequest } from './integrations/http/server-subscription';
export {
  DEFAULT_IGNORE_STATUS_CODES,
  processHttpServerTransactionEvent,
} from './integrations/http/server-transaction-event';
export { recordRequestSession, startRequestSession } from './integrations/http/record-request-session';
export { getClientIPAddress } from './utils/clientIPAddress';
export { filterCollectedUserAgent } from './utils/data-collection/filterCollectedUserAgent';
export { addOutgoingRequestBreadcrumb } from './integrations/http/add-outgoing-request-breadcrumb';
export {
  getRequestUrl,
  getRequestUrlObject,
  getRequestUrlFromClientRequest,
  getRequestOptions,
} from './integrations/http/get-request-url';
export { HTTP_ON_CLIENT_REQUEST, HTTP_ON_SERVER_REQUEST, HTTP2_ON_SERVER_STREAM } from './integrations/http/constants';
export type {
  HttpInstrumentationOptions,
  HttpClientRequest,
  HttpIncomingMessage,
  HttpServerResponse,
  HttpModuleExport,
} from './integrations/http/types';
export type {
  AssertTrue,
  CheckServerRequestOptions,
  ServerRequestOptions,
} from './integrations/http/server-request-options';
export { createFetchIntegration } from './integrations/fetch';
export type { FetchIntegrationOptions } from './integrations/fetch';
export { classifyResponseStreaming } from './utils/responseStreaming';
export type { StreamingGuess } from './utils/responseStreaming';
export { collectInstalledModules, collectInstalledModulesAsync } from './utils/installedModules';
