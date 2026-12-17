import type { InstrumentationConfig } from '../apmTypes';
import { getModuleNames } from './module-names';

// `chat()` takes its middleware per call, and `@tanstack/ai` has no global middleware registry, so
// the integration changes the options of each call. `chat` returns a stream or a promise, depending
// on `stream`, but it runs nothing before it returns, so `Sync` is enough: we only need `start`.
export const tanstackAiConfig = [
  {
    channelName: 'chat',
    module: { name: '@tanstack/ai', versionRange: '>=1.0.0 <2.0.0', filePath: 'dist/esm/activities/chat/index.js' },
    functionQuery: { functionName: 'chat', kind: 'Sync' },
  },
  {
    channelName: 'embed',
    module: { name: '@tanstack/ai', versionRange: '>=1.0.0 <2.0.0', filePath: 'dist/esm/activities/embed/index.js' },
    functionQuery: { functionName: 'embed', kind: 'Async' },
  },
  {
    channelName: 'decide',
    module: { name: '@tanstack/ai', versionRange: '>=1.0.0 <2.0.0', filePath: 'dist/esm/activities/evaluate/index.js' },
    functionQuery: { functionName: 'decide', kind: 'Async' },
  },
  // With `stream: true`, `summarize()` reads `summarizeStream` of the adapter, when it has one, and does
  // not call `runSummarize`. The integration wraps that method, like it does in `chat()`.
  {
    channelName: 'summarizeStream',
    module: {
      name: '@tanstack/ai',
      versionRange: '>=1.0.0 <2.0.0',
      filePath: 'dist/esm/activities/summarize/index.js',
    },
    functionQuery: { functionName: 'summarize', kind: 'Sync' },
  },
  // The media activities and `summarize()` hand their work to an inner `run*` function, which the
  // streaming variants of the media activities also call.
  {
    channelName: 'summarize',
    module: {
      name: '@tanstack/ai',
      versionRange: '>=1.0.0 <2.0.0',
      filePath: 'dist/esm/activities/summarize/index.js',
    },
    functionQuery: { functionName: 'runSummarize', kind: 'Async' },
  },
  {
    channelName: 'generateImage',
    module: {
      name: '@tanstack/ai',
      versionRange: '>=1.0.0 <2.0.0',
      filePath: 'dist/esm/activities/generateImage/index.js',
    },
    functionQuery: { functionName: 'runGenerateImage', kind: 'Async' },
  },
  {
    channelName: 'generateSpeech',
    module: {
      name: '@tanstack/ai',
      versionRange: '>=1.0.0 <2.0.0',
      filePath: 'dist/esm/activities/generateSpeech/index.js',
    },
    functionQuery: { functionName: 'runGenerateSpeech', kind: 'Async' },
  },
  {
    channelName: 'generateTranscription',
    module: {
      name: '@tanstack/ai',
      versionRange: '>=1.0.0 <2.0.0',
      filePath: 'dist/esm/activities/generateTranscription/index.js',
    },
    functionQuery: { functionName: 'runGenerateTranscription', kind: 'Async' },
  },
  {
    channelName: 'generateAudio',
    module: {
      name: '@tanstack/ai',
      versionRange: '>=1.0.0 <2.0.0',
      filePath: 'dist/esm/activities/generateAudio/index.js',
    },
    functionQuery: { functionName: 'runGenerateAudio', kind: 'Async' },
  },
] satisfies InstrumentationConfig[];

export const tanstackAiModuleNames = /* @__PURE__ */ getModuleNames(tanstackAiConfig);

export const tanstackAiChannels = {
  TANSTACK_AI_CHAT: 'orchestrion:@tanstack/ai:chat',
  TANSTACK_AI_EMBED: 'orchestrion:@tanstack/ai:embed',
  TANSTACK_AI_DECIDE: 'orchestrion:@tanstack/ai:decide',
  TANSTACK_AI_SUMMARIZE: 'orchestrion:@tanstack/ai:summarize',
  TANSTACK_AI_SUMMARIZE_STREAM: 'orchestrion:@tanstack/ai:summarizeStream',
  TANSTACK_AI_GENERATE_IMAGE: 'orchestrion:@tanstack/ai:generateImage',
  TANSTACK_AI_GENERATE_SPEECH: 'orchestrion:@tanstack/ai:generateSpeech',
  TANSTACK_AI_GENERATE_TRANSCRIPTION: 'orchestrion:@tanstack/ai:generateTranscription',
  TANSTACK_AI_GENERATE_AUDIO: 'orchestrion:@tanstack/ai:generateAudio',
} as const;
