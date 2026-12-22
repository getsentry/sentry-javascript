import type { InstrumentationConfig } from '../apmTypes';

import { getModuleNames } from './module-names';

export const openaiAgentsConfig = /* @__PURE__ */ (() =>
  ['js', 'mjs'].map(ext => ({
    channelName: 'run',
    module: { name: '@openai/agents-core', versionRange: '>=0.5.0 <1', filePath: `dist/run.${ext}` },
    functionQuery: { className: 'Runner', methodName: 'run', kind: 'Async' as const },
  })) satisfies InstrumentationConfig[])();

export const openaiAgentsModuleNames = /* @__PURE__ */ getModuleNames(openaiAgentsConfig);

export const openaiAgentsChannels = {
  OPENAI_AGENTS_RUN: 'orchestrion:@openai/agents-core:run',
} as const;
