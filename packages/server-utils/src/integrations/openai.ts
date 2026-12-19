import { defineIntegration } from '@sentry/core';
import { activeOpenAIRun } from '../ai/openai/agent';
import { OPENAI_INTEGRATION_NAME } from '../ai/openai/constants';
import { shouldSkipAiProviderSpan } from '../ai/pi-ai/providers';
import { CHANNELS } from '../orchestrion/channels';
import { openaiModuleNames } from '../orchestrion/config/openai';
import { createOpenAiCompatibleIntegration } from './openai-compatible';

/**
 * Adds tracing for calls made with the OpenAI SDK (`openai` >=4 <8), including chat completions, responses and
 * embeddings. Requires the Sentry runtime hook (`--import`) or a Sentry bundler plugin.
 */
export const openAIIntegration = /* @__PURE__ */ (() =>
  defineIntegration(
    /* @__PURE__ */ createOpenAiCompatibleIntegration({
      // Match the OTel integration name so the two are deduplicated.
      integrationName: OPENAI_INTEGRATION_NAME,
      providerName: 'openai',
      origin: 'auto.ai.openai',
      moduleNames: openaiModuleNames,
      channels: { chat: CHANNELS.OPENAI_CHAT, embeddings: CHANNELS.OPENAI_EMBEDDINGS, decide: CHANNELS.OPENAI_DECIDE },
      shouldSkip: shouldSkipAiProviderSpan,
      activeRun: activeOpenAIRun,
    }),
  ))();
