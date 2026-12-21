import { defineIntegration } from '@sentry/core';
import { CHANNELS } from '../orchestrion/channels';
import { togetherAiModuleNames } from '../orchestrion/config/together-ai';
import { createOpenAiCompatibleIntegration } from './openai-compatible';

/**
 * Adds tracing for chat completions and embeddings made with the `together-ai` SDK (>=0.6.0 <2). Requires the Sentry
 * runtime hook (`--import`) or a Sentry bundler plugin.
 */
export const togetherAIIntegration = /* @__PURE__ */ (() =>
  defineIntegration(
    /* @__PURE__ */ createOpenAiCompatibleIntegration({
      integrationName: 'TogetherAI',
      providerName: 'together_ai',
      origin: 'auto.ai.together_ai',
      moduleNames: togetherAiModuleNames,
      channels: { chat: CHANNELS.TOGETHER_CHAT, embeddings: CHANNELS.TOGETHER_EMBEDDINGS },
    }),
  ))();
