import type { InstrumentationConfig } from '../apmTypes';

import { getModuleNames } from './module-names';

const MESSAGES_FILES = [
  { name: '@anthropic-ai/sdk', versionRange: '>=0.19.2 <0.33.0', filePath: 'resources/messages.js' },
  { name: '@anthropic-ai/sdk', versionRange: '>=0.19.2 <0.33.0', filePath: 'resources/messages.mjs' },
  { name: '@anthropic-ai/sdk', versionRange: '>=0.33.0 <2', filePath: 'resources/messages/messages.js' },
  { name: '@anthropic-ai/sdk', versionRange: '>=0.33.0 <2', filePath: 'resources/messages/messages.mjs' },
];

export const anthropicAiConfig = /* @__PURE__ */ (() =>
  [
    // One entry each for CJS/ESM
    ...MESSAGES_FILES.map(module => ({
      channelName: 'chat',
      module,
      functionQuery: { className: 'Messages', methodName: 'create', kind: 'Sync' as const },
    })),
    // Removed in 1.0.
    ...['resources/completions.js', 'resources/completions.mjs'].map(filePath => ({
      channelName: 'chat',
      module: { name: '@anthropic-ai/sdk', versionRange: '>=0.19.2 <1', filePath },
      functionQuery: { className: 'Completions', methodName: 'create', kind: 'Sync' as const },
    })),
    ...['resources/beta/messages/messages.js', 'resources/beta/messages/messages.mjs'].map(filePath => ({
      channelName: 'chat',
      module: { name: '@anthropic-ai/sdk', versionRange: '>=0.29.0 <2', filePath },
      functionQuery: { className: 'Messages', methodName: 'create', kind: 'Sync' as const },
    })),
    // `messages.stream()` returns a synchronous emitter, not a promise, so `kind: 'Sync'` is required:
    // `Auto`'s promise wrapper never publishes `end` for a non-thenable return, so the span would never end.
    ...MESSAGES_FILES.map(module => ({
      channelName: 'messages-stream',
      module,
      functionQuery: { className: 'Messages', methodName: 'stream', kind: 'Sync' as const },
    })),
    ...['resources/beta/messages/messages.js', 'resources/beta/messages/messages.mjs'].map(filePath => ({
      channelName: 'tool-runner',
      module: { name: '@anthropic-ai/sdk', versionRange: '>=0.63.0 <2', filePath },
      functionQuery: { className: 'Messages', methodName: 'toolRunner', kind: 'Sync' as const },
    })),
    // The constructor, not `sessions.events.toolRunner()`, so runners built directly (e.g. by `EnvironmentWorker`) are covered.
    ...['lib/tools/SessionToolRunner.js', 'lib/tools/SessionToolRunner.mjs'].map(filePath => ({
      channelName: 'session-tool-runner',
      module: { name: '@anthropic-ai/sdk', versionRange: '>=0.97.0 <2', filePath },
      functionQuery: { className: 'SessionToolRunner' },
    })),
    // Thread and tool-runner streams parse the response of their `create()` call themselves, so the chat channel
    // never sees that stream.
    ...['lib/BetaMessageStream.js', 'lib/BetaMessageStream.mjs'].map(filePath => ({
      channelName: 'thread-stream',
      module: { name: '@anthropic-ai/sdk', versionRange: '>=1.2.0 <2', filePath },
      functionQuery: { className: 'BetaMessageStream', methodName: '_start', kind: 'Sync' as const },
    })),
  ] satisfies InstrumentationConfig[])();

export const anthropicAiModuleNames = /* @__PURE__ */ getModuleNames(anthropicAiConfig);

export const anthropicAiChannels = {
  ANTHROPIC_CHAT: 'orchestrion:@anthropic-ai/sdk:chat',
  ANTHROPIC_MESSAGES_STREAM: 'orchestrion:@anthropic-ai/sdk:messages-stream',
  ANTHROPIC_TOOL_RUNNER: 'orchestrion:@anthropic-ai/sdk:tool-runner',
  ANTHROPIC_SESSION_TOOL_RUNNER: 'orchestrion:@anthropic-ai/sdk:session-tool-runner',
  ANTHROPIC_THREAD_STREAM: 'orchestrion:@anthropic-ai/sdk:thread-stream',
} as const;
