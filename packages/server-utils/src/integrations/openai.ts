import { defineIntegration } from '@sentry/core';
import { activeOpenAIRun } from '../ai/openai/agent';
import { OPENAI_INTEGRATION_NAME } from '../ai/openai/constants';
import { shouldSkipAiProviderSpan } from '../ai/pi-ai/providers';
import { CHANNELS } from '../orchestrion/channels';
import { openaiModuleNames } from '../orchestrion/config/openai';
import { createOpenAiCompatibleIntegration } from './openai-compatible';

/**
 * Diagnostics-channel-based OpenAI integration. Subscribes to the `orchestrion:openai:*`
 * diagnostics_channels injected into `openai`'s `create` methods (chat completions, responses, embeddings,
 * conversations, decisions), so it requires the Sentry runtime hook or bundler plugin.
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
