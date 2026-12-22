import type { InstrumentationConfig } from '../apmTypes';

import { getModuleNames } from './module-names';

// `@openrouter/sdk` is ESM-only, so there is one built file per resource. Before 0.11.2 the request body was not
// nested under `chatRequest` and `responsesRequest`.
const MODULE = { name: '@openrouter/sdk', versionRange: '>=0.11.2 <2' } as const;

export const openRouterConfig = /* @__PURE__ */ (() =>
  [
    {
      channelName: 'chat',
      module: { ...MODULE, filePath: 'esm/sdk/chat.js' },
      functionQuery: { className: 'Chat', methodName: 'send', kind: 'Auto' as const },
    },
    // Before 1.2, `responses.js` held `beta.responses`; it now holds the top-level `responses`.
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
  ] satisfies InstrumentationConfig[])();

export const openRouterModuleNames = /* @__PURE__ */ getModuleNames(openRouterConfig);

export const openRouterChannels = {
  OPENROUTER_CHAT: 'orchestrion:@openrouter/sdk:chat',
  OPENROUTER_RESPONSES: 'orchestrion:@openrouter/sdk:responses',
} as const;
