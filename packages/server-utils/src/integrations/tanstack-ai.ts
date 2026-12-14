import * as diagnosticsChannel from '../utils/diagnosticsChannel';
import type { IntegrationFn } from '@sentry/core';
import { GEN_AI_RESPONSE_STREAMING } from '@sentry/conventions/attributes';
import { consoleSandbox, defineIntegration, isObjectLike } from '@sentry/core';
import type { TanstackAIOptions } from '../ai/tanstack-ai';
import { instrumentTanstackAIChatCall } from '../ai/tanstack-ai';
import type { TanstackAIActivity } from '../ai/tanstack-ai/activities';
import {
  isNativeSummarizeStream,
  startTanstackAIActivitySpan,
  wrapSummarizeStreamCall,
} from '../ai/tanstack-ai/activities';
import { TANSTACK_AI_INTEGRATION_NAME, TANSTACK_AI_MIDDLEWARE_BRAND } from '../ai/tanstack-ai/constants';
import { CHANNELS } from '../orchestrion/channels';
import { tanstackAiModuleNames } from '../orchestrion/config/tanstack-ai';
import { invokeOrchestrionInstrumentation } from '../orchestrion/instrumentation';
import type { OrchestrionChannelContext } from '../orchestrion/types';
import { bindTracingChannelToSpan, safeChannelCallback } from '../tracing-channel';

type ActivityChannelContext = OrchestrionChannelContext & {
  _sentryEndSpan?: ReturnType<typeof startTanstackAIActivitySpan>[1];
  _sentryEnd?: (error?: unknown) => void;
};

const ACTIVITY_CHANNELS = /* @__PURE__ */ (() =>
  [
    { channel: CHANNELS.TANSTACK_AI_EMBED, activity: 'embed' },
    { channel: CHANNELS.TANSTACK_AI_DECIDE, activity: 'decide' },
    { channel: CHANNELS.TANSTACK_AI_SUMMARIZE, activity: 'summarize' },
    { channel: CHANNELS.TANSTACK_AI_GENERATE_IMAGE, activity: 'image' },
    { channel: CHANNELS.TANSTACK_AI_GENERATE_SPEECH, activity: 'speech' },
    { channel: CHANNELS.TANSTACK_AI_GENERATE_TRANSCRIPTION, activity: 'transcription' },
    { channel: CHANNELS.TANSTACK_AI_GENERATE_AUDIO, activity: 'audio' },
  ] as const satisfies ReadonlyArray<{ channel: string; activity: TanstackAIActivity }>)();

const _tanstackAIIntegration = ((options: TanstackAIOptions = {}) => {
  return {
    name: TANSTACK_AI_INTEGRATION_NAME,
    setup(client) {
      // The spans are made active by wrapping the adapter and the tools, not by the channel.
      invokeOrchestrionInstrumentation(client, tanstackAiModuleNames, instrumentTanstackAI, [options], {
        requiresTracingChannelBinding: false,
      });
      // These spans cover the whole call, so the channel makes them active.
      invokeOrchestrionInstrumentation(client, tanstackAiModuleNames, instrumentTanstackAIActivities, [options]);
    },
  };
}) satisfies IntegrationFn;

let warnedOtelMiddleware = false;

function instrumentTanstackAI(options: TanstackAIOptions): void {
  diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.TANSTACK_AI_CHAT).start.subscribe(message => {
    safeChannelCallback(() => {
      const data = message as OrchestrionChannelContext;
      const call = data.arguments[0];
      if (!isObjectLike(call)) {
        return;
      }
      const existing = call.middleware;
      // `chat()` throws for middleware that is not an array. Leave that error to it.
      if (existing !== undefined && !Array.isArray(existing)) {
        return;
      }
      if (existing?.some(entry => isObjectLike(entry) && entry[TANSTACK_AI_MIDDLEWARE_BRAND])) {
        return;
      }
      if (existing?.some(entry => isObjectLike(entry) && entry.name === 'otel')) {
        warnOtelMiddleware();
      }
      data.arguments[0] = instrumentTanstackAIChatCall(options, call);
    });
  });
}

function instrumentTanstackAIActivities(options: TanstackAIOptions): void {
  for (const { channel, activity } of ACTIVITY_CHANNELS) {
    bindTracingChannelToSpan(
      diagnosticsChannel.tracingChannel<ActivityChannelContext>(channel),
      data =>
        safeChannelCallback(() => {
          const call = data.arguments[0];
          if (!isObjectLike(call)) {
            return undefined;
          }
          const [span, endSpan] = startTanstackAIActivitySpan(options, activity, call);
          data._sentryEndSpan = endSpan;
          return span;
        }),
      { beforeSpanEnd: endActivitySpan },
    );
  }

  bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<ActivityChannelContext>(CHANNELS.TANSTACK_AI_SUMMARIZE_STREAM),
    data =>
      safeChannelCallback(() => {
        const call = data.arguments[0];
        if (!isObjectLike(call) || !isNativeSummarizeStream(call)) {
          return undefined;
        }
        const [span, endSpan] = startTanstackAIActivitySpan(options, 'summarize', call);
        span.setAttribute(GEN_AI_RESPONSE_STREAMING, true);
        data._sentryEndSpan = endSpan;
        data.arguments[0] = wrapSummarizeStreamCall(
          call,
          span,
          result => {
            data.result = result;
          },
          error => data._sentryEnd?.(error),
        );
        return span;
      }),
    {
      // `summarize()` returns the stream before it runs, so the span ends with the stream.
      deferSpanEnd: ({ data, end }) => {
        data._sentryEnd = end;
        return true;
      },
      beforeSpanEnd: endActivitySpan,
    },
  );
}

function endActivitySpan(_span: unknown, data: ActivityChannelContext): void {
  safeChannelCallback(() => data._sentryEndSpan?.('error' in data ? { error: data.error } : { response: data.result }));
}

function warnOtelMiddleware(): void {
  if (warnedOtelMiddleware) {
    return;
  }
  warnedOtelMiddleware = true;
  consoleSandbox(() => {
    // eslint-disable-next-line no-console
    console.warn(
      "[Sentry] `tanstackAIIntegration` is active and a `chat()` call also uses TanStack's otelMiddleware, so each run is recorded twice. Remove otelMiddleware to avoid duplicate spans.",
    );
  });
}

/**
 * Traces the `chat()`, `embed()`, `decide()`, `summarize()`, `generateImage()`, `generateSpeech()`,
 * `generateTranscription()` and `generateAudio()` calls of TanStack AI (`@tanstack/ai` >= 1.0.0 < 2),
 * through the `orchestrion:@tanstack/ai:*` channels. Each `chat()` call gets a `gen_ai.invoke_agent` span,
 * with a `gen_ai.chat` span for each model call and a `gen_ai.execute_tool` span for each tool run.
 * Each `embed()` call gets a `gen_ai.embeddings` span, each `decide()` call a `gen_ai.decide` span,
 * and each call of the other activities a `gen_ai.generate_content` span.
 * The provider integrations (OpenAI, Anthropic, Google GenAI, ...) skip the model calls of TanStack AI.
 * Enabled by default.
 * Needs the Sentry runtime hook (`--import`) or bundler plugin.
 *
 * @example
 * ```javascript
 * Sentry.init({
 *   integrations: [Sentry.tanstackAIIntegration({ recordInputs: true, recordOutputs: true })],
 * });
 * ```
 */
export const tanstackAIIntegration = /* @__PURE__ */ defineIntegration(_tanstackAIIntegration);
