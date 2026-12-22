import type { InstrumentationConfig } from '../apmTypes';

import { getModuleNames } from './module-names';

// `query` is minified and renamed in every release, only its export name is stable. The package is ESM-only.
export const claudeAgentSdkConfig = /* @__PURE__ */ (() =>
  ['sdk.mjs', 'core.mjs'].map(filePath => ({
    channelName: 'query',
    module: { name: '@anthropic-ai/claude-agent-sdk', versionRange: '>=0.1.0 <1', filePath },
    functionQuery: { functionName: 'query', kind: 'Sync' as const, isExportAlias: true },
  })) satisfies InstrumentationConfig[])();

export const claudeAgentSdkModuleNames = /* @__PURE__ */ getModuleNames(claudeAgentSdkConfig);

export const claudeAgentSdkChannels = {
  CLAUDE_AGENT_SDK_QUERY: 'orchestrion:@anthropic-ai/claude-agent-sdk:query',
} as const;
