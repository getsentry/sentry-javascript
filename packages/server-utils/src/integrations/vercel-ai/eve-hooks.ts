import type { isEveAiSdkCall, runInEveModelCallSpan, runInEveToolSpan } from '../../ai/eve';

/**
 * What the Vercel AI integration needs from the eve instrumentation, set by `Sentry.eveInstrumentation()`. Held here
 * rather than imported, so apps that don't use eve don't bundle it.
 */
export interface EveAiSdkHooks {
  isEveAiSdkCall: typeof isEveAiSdkCall;
  runInEveModelCallSpan: typeof runInEveModelCallSpan;
  runInEveToolSpan: typeof runInEveToolSpan;
}

let eveAiSdkHooks: EveAiSdkHooks | undefined;

export function setEveAiSdkHooks(hooks: EveAiSdkHooks): void {
  eveAiSdkHooks = hooks;
}

export function getEveAiSdkHooks(): EveAiSdkHooks | undefined {
  return eveAiSdkHooks;
}
