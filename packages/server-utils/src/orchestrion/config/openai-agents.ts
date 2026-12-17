import type { InstrumentationConfig } from '../apmTypes';

const MODULE_NAME = '@openai/agents-core';

export const openAIAgentsConfig = /* @__PURE__ */ (() =>
  ['js', 'mjs'].flatMap(ext => {
    const file = (path: string) => ({
      name: MODULE_NAME,
      // Earlier versions handle tool errors inline, so Sentry would report failed tools as successful.
      versionRange: '>=0.14.3 <0.24.0',
      filePath: `dist/${path}.${ext}`,
    });
    return [
      {
        channelName: 'run',
        module: file('run'),
        functionQuery: { className: 'Runner', methodName: 'run', kind: 'Async' },
      },
      {
        channelName: 'tool',
        module: file('tool'),
        functionQuery: { functionName: 'invokeFunctionTool', kind: 'Async' },
      },
      {
        channelName: 'failure',
        module: file('tool'),
        functionQuery: { functionName: 'resolveToolFailure', kind: 'Async' },
      },
      {
        channelName: 'failure',
        module: file('tool'),
        // Both default and custom timeout handlers can return ordinary tool results.
        astQuery:
          'FunctionDeclaration[id.name="invokeFunctionToolWithTimeout"] CallExpression[callee.name="setTimeout"] > ArrowFunctionExpression',
        functionQuery: { kind: 'Sync' },
      },
      {
        channelName: 'handoff',
        module: file('runner/toolExecution'),
        functionQuery: { functionName: 'executeHandoffCalls', kind: 'Async' },
      },
    ] as const satisfies InstrumentationConfig[];
  }))();

export const openAIAgentsModuleNames = [MODULE_NAME];

/** Derive the subscriber names from the same module and channel names as the transform. */
export function openAIAgentsChannel(name: (typeof openAIAgentsConfig)[number]['channelName']): string {
  return `orchestrion:${MODULE_NAME}:${name}`;
}
