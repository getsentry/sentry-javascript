import type { InstrumentationConfig } from '../apmTypes';

import { getModuleNames } from './module-names';

// `@openrouter/sdk` is ESM-only, so there is one built file per resource. Before 0.11.2 the request body was not
// nested under a key such as `chatRequest`.
const MODULE = { name: '@openrouter/sdk', versionRange: '>=0.11.2 <2' } as const;

export const openRouterConfig = /* @__PURE__ */ (() =>
  [
    {
      channelName: 'chat',
      module: { ...MODULE, filePath: 'esm/sdk/chat.js' },
      functionQuery: { className: 'Chat', methodName: 'send', kind: 'Auto' as const },
    },
    // Before 1.1, `responses.js` held `beta.responses`; it now holds the top-level `responses`.
    {
      channelName: 'responses',
      module: { ...MODULE, filePath: 'esm/sdk/responses.js' },
      functionQuery: { className: 'Responses', methodName: 'send', kind: 'Auto' as const },
    },
    {
      channelName: 'responses',
      module: { ...MODULE, filePath: 'esm/sdk/betaresponses.js' },
      functionQuery: { className: 'BetaResponses', methodName: 'send', kind: 'Auto' as const },
    },
    {
      channelName: 'embeddings',
      module: { ...MODULE, filePath: 'esm/sdk/embeddings.js' },
      functionQuery: { className: 'Embeddings', methodName: 'generate', kind: 'Auto' as const },
    },
    // Until the top-level `decisions` API, `decisions.js` held `alpha.decisions`; it now holds the top-level one.
    {
      channelName: 'decisions',
      module: { ...MODULE, filePath: 'esm/sdk/decisions.js' },
      functionQuery: { className: 'Decisions', methodName: 'create', kind: 'Auto' as const },
    },
    {
      channelName: 'decisions',
      module: { ...MODULE, filePath: 'esm/sdk/alphadecisions.js' },
      functionQuery: { className: 'AlphaDecisions', methodName: 'create', kind: 'Auto' as const },
    },
    {
      channelName: 'decisions',
      module: { ...MODULE, filePath: 'esm/sdk/systemone.js' },
      functionQuery: { className: 'SystemOne', methodName: 'create', kind: 'Auto' as const },
    },
  ] satisfies InstrumentationConfig[])();

export const openRouterModuleNames = /* @__PURE__ */ getModuleNames(openRouterConfig);

export const openRouterChannels = {
  OPENROUTER_CHAT: 'orchestrion:@openrouter/sdk:chat',
  OPENROUTER_RESPONSES: 'orchestrion:@openrouter/sdk:responses',
  OPENROUTER_EMBEDDINGS: 'orchestrion:@openrouter/sdk:embeddings',
  OPENROUTER_DECISIONS: 'orchestrion:@openrouter/sdk:decisions',
} as const;
