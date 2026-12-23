import type { InstrumentationConfig } from '../apmTypes';

import { getModuleNames } from './module-names';

export const openaiAgentsConfig = /* @__PURE__ */ (() =>
  ['js', 'mjs'].flatMap(ext => {
    const file = (name: string) => ({
      name: '@openai/agents-core',
      versionRange: '>=0.5.0 <1',
      filePath: `dist/${name}.${ext}`,
    });

    return [
      {
        channelName: 'run',
        module: file('run'),
        functionQuery: { className: 'Runner', methodName: 'run', kind: 'Async' as const },
      },
      {
        channelName: 'tool',
        module: file('tool'),
        functionQuery: { functionName: 'invokeFunctionTool', kind: 'Async' as const },
      },
      {
        channelName: 'tool_attempt',
        module: file('tool'),
        // Rejects when a tool fails. `invokeFunctionTool` resolves with an error text for the model then.
        functionQuery: { functionName: '_invoke', kind: 'Async' as const },
      },
    ];
  }) satisfies InstrumentationConfig[])();

export const openaiAgentsModuleNames = /* @__PURE__ */ getModuleNames(openaiAgentsConfig);

export const openaiAgentsChannels = {
  OPENAI_AGENTS_RUN: 'orchestrion:@openai/agents-core:run',
  OPENAI_AGENTS_TOOL: 'orchestrion:@openai/agents-core:tool',
  OPENAI_AGENTS_TOOL_ATTEMPT: 'orchestrion:@openai/agents-core:tool_attempt',
} as const;
