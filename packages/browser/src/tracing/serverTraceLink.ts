import type { Client } from '@sentry/core';

export interface ServerTraceLink {
  traceId: string;
  spanId: string;
  sampled: boolean | undefined;
}

const SERVER_TRACE_LINKS = new WeakMap<Client, ServerTraceLink | undefined>();

/** Stores the span context of the server trace that rendered the current pageload. */
export function setServerTraceLink(client: Client, link: ServerTraceLink | undefined): void {
  SERVER_TRACE_LINKS.set(client, link);
}

/** Returns the span context of the server trace that rendered the current pageload, if any. */
export function getServerTraceLink(client: Client): ServerTraceLink | undefined {
  return SERVER_TRACE_LINKS.get(client);
}
