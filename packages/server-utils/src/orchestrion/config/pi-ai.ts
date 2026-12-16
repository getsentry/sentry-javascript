import type { InstrumentationConfig } from '../apmTypes';

import { getModuleNames } from './module-names';

const module = { name: '@earendil-works/pi-ai', versionRange: '>=0.80.0 <2.0.0' };

type Kind = 'Sync' | 'Async';

const modelsMethod = (methodName: string, channelName: string, kind: Kind): InstrumentationConfig => ({
  channelName,
  module: { ...module, filePath: 'dist/models.js' },
  functionQuery: { className: 'ModelsImpl', methodName, kind },
});

const compatFunction = (functionName: string, channelName: string, kind: Kind): InstrumentationConfig => ({
  channelName,
  module: { ...module, filePath: 'dist/compat.js' },
  functionQuery: { functionName, kind },
});

const API_MODULES = [
  'anthropic-messages',
  'azure-openai-responses',
  'bedrock-converse-stream',
  'google-generative-ai',
  'google-interactions',
  'google-vertex',
  'mistral-conversations',
  'openai-codex-responses',
  'openai-completions',
  'openai-responses',
  'pi-messages',
];

const apiFunctions = (expressionName: string): InstrumentationConfig[] =>
  API_MODULES.map(api => ({
    channelName: 'stream',
    module: { ...module, filePath: `dist/api/${api}.js` },
    functionQuery: { expressionName, kind: 'Sync' },
  }));

// `ModelsImpl` is what `createModels()` returns, and what Flue and pi-durable send their requests
// through; the `compat` functions are the standalone API. The `complete` functions only await the
// stream of their `stream` counterpart, and the integration leaves out that nested call, so the
// span of a request still tells whether its caller streamed it. `streamDeferred` and `fetchDeferred`
// fetch the answer of a request the provider parked. `ModelsImpl` and `compat` dispatch to the
// `dist/api/*` functions, and the integration leaves out those nested calls too; the API functions
// get their own span only when an app imports an API module and calls it directly.
export const piAiConfig = /* @__PURE__ */ (() =>
  [
    modelsMethod('stream', 'stream', 'Sync'),
    modelsMethod('streamSimple', 'stream', 'Sync'),
    compatFunction('stream', 'stream', 'Sync'),
    compatFunction('streamSimple', 'stream', 'Sync'),
    modelsMethod('complete', 'complete', 'Async'),
    modelsMethod('completeSimple', 'complete', 'Async'),
    compatFunction('complete', 'complete', 'Async'),
    compatFunction('completeSimple', 'complete', 'Async'),
    modelsMethod('streamDeferred', 'stream', 'Sync'),
    modelsMethod('fetchDeferred', 'complete', 'Async'),
    ...apiFunctions('stream'),
    ...apiFunctions('streamSimple'),
  ] satisfies InstrumentationConfig[])();

export const piAiModuleNames = /* @__PURE__ */ getModuleNames(piAiConfig);

export const piAiChannels = {
  PI_AI_STREAM: 'orchestrion:@earendil-works/pi-ai:stream',
  PI_AI_COMPLETE: 'orchestrion:@earendil-works/pi-ai:complete',
} as const;
