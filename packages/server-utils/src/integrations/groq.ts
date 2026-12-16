import { defineIntegration } from '@sentry/core';
import { CHANNELS } from '../orchestrion/channels';
import { groqModuleNames } from '../orchestrion/config/groq';
import { createOpenAiCompatibleIntegration } from './openai-compatible';

// Exported so LangChain can add it to its provider-skip list: `@langchain/groq` drives `groq-sdk`, so
// a `ChatGroq` call would otherwise open both a LangChain span and this integration's Groq span.
export const GROQ_INTEGRATION_NAME = 'Groq' as const;

/**
 * Adds tracing for chat completions and embeddings made with the Groq SDK (`groq-sdk` >=0.3.0 <2). Requires the Sentry
 * runtime hook (`--import`) or a Sentry bundler plugin.
 */
export const groqIntegration = /* @__PURE__ */ (() =>
  defineIntegration(
    /* @__PURE__ */ createOpenAiCompatibleIntegration({
      integrationName: GROQ_INTEGRATION_NAME,
      providerName: 'groq',
      origin: 'auto.ai.groq',
      moduleNames: groqModuleNames,
      channels: { chat: CHANNELS.GROQ_CHAT, embeddings: CHANNELS.GROQ_EMBEDDINGS },
    }),
  ))();
