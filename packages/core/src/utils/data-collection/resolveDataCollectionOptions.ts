import type {
  CollectBehavior,
  DataCollection,
  HttpHeadersCollection,
  ResolvedDataCollection,
} from '../../types/datacollection';

const DEFAULT_HTTP_BODIES: ResolvedDataCollection['httpBodies'] = [
  'incomingRequest',
  'outgoingRequest',
  'incomingResponse',
  'outgoingResponse',
];

function isCollectBehavior(value: CollectBehavior | HttpHeadersCollection): value is CollectBehavior {
  return typeof value === 'boolean' || 'allow' in value || 'deny' in value;
}

function resolveHttpHeaders(httpHeaders: DataCollection['httpHeaders']): ResolvedDataCollection['httpHeaders'] {
  if (httpHeaders === undefined) {
    return { request: true, response: true };
  }

  if (isCollectBehavior(httpHeaders)) {
    return { request: httpHeaders, response: httpHeaders };
  }

  return {
    request: httpHeaders.request ?? true,
    response: httpHeaders.response ?? true,
  };
}

/**
 * Resolves the effective `DataCollection` configuration from client options.
 *
 * Precedence:
 * 1. Spec defaults
 * 2. Fields explicitly set in `dataCollection`
 */
export function resolveDataCollectionOptions(options: {
  dataCollection?: DataCollection;
  includeServerName?: boolean;
}): ResolvedDataCollection {
  const dc = options.dataCollection ?? {};

  return {
    userInfo: dc.userInfo ?? true,
    cookies: dc.cookies ?? true,
    httpHeaders: resolveHttpHeaders(dc.httpHeaders),
    httpBodies: dc.httpBodies ?? DEFAULT_HTTP_BODIES,
    urlQueryParams: dc.urlQueryParams ?? true,
    graphQL: {
      document: dc.graphQL?.document ?? true,
      variables: dc.graphQL?.variables ?? true,
    },
    genAI: {
      inputs: dc.genAI?.inputs ?? true,
      outputs: dc.genAI?.outputs ?? true,
    },
    mcp: {
      inputs: dc.mcp?.inputs ?? true,
      outputs: dc.mcp?.outputs ?? true,
    },
    databaseQueryData: dc.databaseQueryData ?? true,
    queues: dc.queues ?? true,
    // TODO(v12): Remove the `includeServerName` fallback.
    // oxlint-disable-next-line typescript/no-deprecated
    hostName: dc.hostName ?? options.includeServerName ?? true,
    stackFrameVariables: dc.stackFrameVariables ?? true,
    frameContextLines: dc.frameContextLines ?? 5,
  };
}
