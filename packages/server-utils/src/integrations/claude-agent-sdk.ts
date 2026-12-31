import * as diagnosticsChannel from '../utils/diagnosticsChannel';
import type { IntegrationFn } from '@sentry/core';
import {
  defineIntegration,
  getActiveSpan,
  getCurrentScope,
  hasTracingChannelBinding,
  isObjectLike,
} from '@sentry/core';
import type { ClaudeAgentSdkOptions, RunState } from '../ai/claude-agent-sdk';
import { createRun, finishRun, instrumentQueryParams, isQuery, patchQuery } from '../ai/claude-agent-sdk';
import { CLAUDE_AGENT_SDK_INTEGRATION_NAME } from '../ai/claude-agent-sdk/constants';
import type { ClaudeAgentSdkQueryParams } from '../ai/claude-agent-sdk/types';
import { CHANNELS } from '../orchestrion/channels';
import { claudeAgentSdkModuleNames } from '../orchestrion/config/claude-agent-sdk';
import { invokeOrchestrionInstrumentation } from '../orchestrion/instrumentation';
import type { OrchestrionChannelContext } from '../orchestrion/types';
import { bindSpanToChannelStore, safeChannelCallback } from '../tracing-channel';

type QueryChannelContext = OrchestrionChannelContext & {
  _sentryClaudeAgentRun?: { run: RunState; hideStreamEvents: boolean };
};

const _claudeAgentSdkIntegration = ((options: ClaudeAgentSdkOptions = {}) => {
  return {
    name: CLAUDE_AGENT_SDK_INTEGRATION_NAME,
    setup(client) {
      // Without the async context binding only app spans lose their parent, so it is not required.
      invokeOrchestrionInstrumentation(client, claudeAgentSdkModuleNames, instrumentClaudeAgentSdk, [options], {
        requiresTracingChannelBinding: false,
      });
    },
  };
}) satisfies IntegrationFn;

function instrumentClaudeAgentSdk(options: ClaudeAgentSdkOptions): void {
  const channel = diagnosticsChannel.tracingChannel<QueryChannelContext>(CHANNELS.CLAUDE_AGENT_SDK_QUERY);
  const bound = hasTracingChannelBinding();
  if (bound) {
    // App hooks, `canUseTool` and in-process MCP tools run in the context of the `query()` call, so the
    // current turn is made active in a scope forked for it. The app's own reads keep their context.
    bindSpanToChannelStore(channel, data => startQuery(data, options)?.turn.span);
  }
  channel.start.subscribe(message => {
    safeChannelCallback(() => {
      const data = message as QueryChannelContext;
      if (!bound) {
        startQuery(data, options);
        return;
      }
      // Subscribers run inside the bound store.
      const run = data._sentryClaudeAgentRun?.run;
      if (run && getActiveSpan() === run.turn.span) {
        run.queryScope = getCurrentScope();
      }
    });
  });
  // Also after a throw: `query()` throws for invalid options before it returns.
  channel.end.subscribe(message => {
    safeChannelCallback(() => endQuery(message as QueryChannelContext));
  });
}

/** Returns the run of a sampled query. */
function startQuery(data: QueryChannelContext, options: ClaudeAgentSdkOptions): RunState | undefined {
  const params = data.arguments[0];
  if (!isObjectLike(params) || (params.options !== undefined && !isObjectLike(params.options))) {
    return undefined;
  }
  const queryParams = params as ClaudeAgentSdkQueryParams;
  const run = createRun(options, queryParams);
  if (!run.turn.span.isRecording()) {
    run.turn.span.end();
    return undefined;
  }
  const instrumented = instrumentQueryParams(queryParams, options.enablePartialMessages !== false);
  data.arguments[0] = instrumented.params;
  data._sentryClaudeAgentRun = { run, hideStreamEvents: instrumented.hideStreamEvents };
  return run;
}

function endQuery(data: QueryChannelContext): void {
  const state = data._sentryClaudeAgentRun;
  if (!state) {
    return;
  }
  data._sentryClaudeAgentRun = undefined;
  if ('error' in data) {
    finishRun(state.run, data.error);
  } else if (isQuery(data.result)) {
    patchQuery(data.result, state.run, state.hideStreamEvents);
  } else {
    finishRun(state.run);
  }
}

/**
 * Adds tracing for `query()` of the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk` >=0.2.113 <1).
 * Requires the Sentry runtime hook (`--import`) or a Sentry bundler plugin. Turns on `includePartialMessages`
 * when unset, for output token counts, and hides those stream events from your code.
 */
export const claudeAgentSdkIntegration = /* @__PURE__ */ defineIntegration(_claudeAgentSdkIntegration);
