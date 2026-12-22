import * as diagnosticsChannel from '../utils/diagnosticsChannel';
import type { IntegrationFn } from '@sentry/core';
import { defineIntegration } from '@sentry/core';
import { CLAUDE_AGENT_SDK_INTEGRATION_NAME } from '../ai/claude-agent-sdk/constants';
import { isPartialMessage, observeClaudeMessages } from '../ai/claude-agent-sdk/messages';
import { startRunSpan } from '../ai/claude-agent-sdk/run';
import { sendsClaudeTelemetryToSentry } from '../ai/claude-agent-sdk/telemetry-env';
import { observePrompt, traceRuns } from '../ai/claude-agent-sdk/trace-runs';
import type { ClaudeMessage, ClaudeQueryParams } from '../ai/claude-agent-sdk/types';
import type { GenAiOptions } from '../ai/core/utils';
import { markCancelledIfAborted, resolveAIRecordingOptions } from '../ai/core/utils';
import { CHANNELS } from '../orchestrion/channels';
import { claudeAgentSdkModuleNames } from '../orchestrion/config/claude-agent-sdk';
import { invokeOrchestrionInstrumentation } from '../orchestrion/instrumentation';
import type { OrchestrionChannelContext } from '../orchestrion/types';
import { bindTracingChannelToSpan } from '../tracing-channel';

const _claudeAgentSDKIntegration = ((options: GenAiOptions = {}) => {
  return {
    name: CLAUDE_AGENT_SDK_INTEGRATION_NAME,
    setup(client) {
      invokeOrchestrionInstrumentation(client, claudeAgentSdkModuleNames, instrumentClaudeAgentSdk, [options]);
    },
  };
}) satisfies IntegrationFn;

interface ClaudeQueryContext extends OrchestrionChannelContext {
  /** The messages read from an iterable prompt that no run has as its input yet. */
  _sentryPrompts?: unknown[];
  /** Whether we turned on `includePartialMessages`, so the app must not get the messages that it adds. */
  _sentryHidePartialMessages?: boolean;
}

function instrumentClaudeAgentSdk(options: GenAiOptions): void {
  bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<ClaudeQueryContext>(CHANNELS.CLAUDE_AGENT_SDK_QUERY),
    data => {
      const params = getQueryParams(data);
      if (sendsClaudeTelemetryToSentry(params.options)) {
        return undefined;
      }

      const { recordInputs } = resolveAIRecordingOptions(options);
      const span = startRunSpan(params, recordInputs);
      if (span.isRecording()) {
        data._sentryPrompts = [];
        data._sentryHidePartialMessages = !params.options?.includePartialMessages;
        data.arguments[0] = {
          ...params,
          prompt: recordInputs ? observePrompt(params.prompt, data._sentryPrompts) : params.prompt,
          // Only partial messages have the output tokens of each model call, which Sentry needs to add up the cost.
          options: { ...params.options, includePartialMessages: true },
        };
      }
      return span;
    },
    {
      beforeSpanEnd: (span, data) => {
        if ('error' in data) {
          markCancelledIfAborted(span, getQueryParams(data).options?.abortController?.signal);
        }
      },
      // The run goes on after `query()` returned, for as long as it sends messages.
      deferSpanEnd: ({ span, data, end }) => {
        if (!span.isRecording()) {
          return false;
        }
        const { onMessage, onEnd } = traceRuns(
          span,
          end,
          getQueryParams(data),
          resolveAIRecordingOptions(options),
          data._sentryPrompts ?? [],
        );
        const isHidden = (message: ClaudeMessage): boolean =>
          !!data._sentryHidePartialMessages && isPartialMessage(message);
        return observeClaudeMessages(data.result, isHidden, onMessage, onEnd);
      },
    },
  );
}

function getQueryParams(data: OrchestrionChannelContext): ClaudeQueryParams {
  return (data.arguments[0] as ClaudeQueryParams | undefined) ?? {};
}

/**
 * Adds tracing for agent runs started with `query()` of the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk` >=0.1.0
 * <1). Requires the Sentry runtime hook (`--import`). Keep the package external when you bundle your app, because it cannot
 * run from a bundle.
 */
export const claudeAgentSDKIntegration = /* @__PURE__ */ defineIntegration(_claudeAgentSDKIntegration);
