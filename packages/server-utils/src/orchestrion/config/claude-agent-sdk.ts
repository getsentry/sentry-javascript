import type { InstrumentationConfig } from '../apmTypes';

import { getModuleNames } from './module-names';

// `query()` returns its `Query` before it runs anything, and the `Query` is not a thenable, so `Sync`.
// The bundles export a minified local name as `query`, hence `isExportAlias`. From 0.3.282 the `/core`
// entry is a separate bundle with its own `query()`.
export const claudeAgentSdkConfig = [
  {
    channelName: 'query',
    module: { name: '@anthropic-ai/claude-agent-sdk', versionRange: '>=0.2.113 <1.0.0', filePath: 'sdk.mjs' },
    functionQuery: { functionName: 'query', kind: 'Sync', isExportAlias: true },
  },
  {
    channelName: 'query',
    module: { name: '@anthropic-ai/claude-agent-sdk', versionRange: '>=0.3.282 <1.0.0', filePath: 'core.mjs' },
    functionQuery: { functionName: 'query', kind: 'Sync', isExportAlias: true },
  },
] satisfies InstrumentationConfig[];

export const claudeAgentSdkModuleNames = /* @__PURE__ */ getModuleNames(claudeAgentSdkConfig);

export const claudeAgentSdkChannels = {
  CLAUDE_AGENT_SDK_QUERY: 'orchestrion:@anthropic-ai/claude-agent-sdk:query',
} as const;
