import type { Client } from '@sentry/core';
import { getClient } from '@sentry/core';
import type { isEveAiSdkCall, runInEveModelCallSpan, runInEveToolSpan } from '../../ai/eve';

/**
 * What the Vercel AI integration needs from the eve instrumentation, set for a client by `eveIntegration()`. Held here
 * rather than imported, so apps that don't use eve don't bundle it.
 */
export interface EveAiSdkHooks {
  isEveAiSdkCall: typeof isEveAiSdkCall;
  runInEveModelCallSpan: typeof runInEveModelCallSpan;
  runInEveToolSpan: typeof runInEveToolSpan;
}

const hooksByClient = new WeakMap<Client, EveAiSdkHooks>();
let hasHooks = false;

export function setEveAiSdkHooks(client: Client, hooks: EveAiSdkHooks): void {
  hooksByClient.set(client, hooks);
  hasHooks = true;
}

/** The eve hooks of the current client, if it set eve up. */
export function getEveAiSdkHooks(): EveAiSdkHooks | undefined {
  const client = hasHooks ? getClient() : undefined;
  return client && hooksByClient.get(client);
}

let eveEventSpansEnabled = false;

/** Whether the eve instrumentation builds spans from eve's events, which eve sends content in from 1.14. */
export function setEveEventSpansEnabled(enabled: boolean): void {
  eveEventSpansEnabled = enabled;
}

export function isEveEventSpansEnabled(): boolean {
  return eveEventSpansEnabled;
}
