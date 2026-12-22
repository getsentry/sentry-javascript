import {
  GEN_AI_AGENT_NAME,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PIPELINE_NAME,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import type { IntegrationFn, Span, SpanAttributes } from '@sentry/core';
import { defineIntegration, getActiveSpan, startInactiveSpan } from '@sentry/core';
import { getErrorStatus, getRequestSignal, isCallerAbort } from '../ai/core/utils';
import { CHANNELS } from '../orchestrion/channels';
import { openaiAgentsModuleNames } from '../orchestrion/config/openai-agents';
import { invokeOrchestrionInstrumentation } from '../orchestrion/instrumentation';
import type { OrchestrionChannelContext } from '../orchestrion/types';
import { bindTracingChannelToSpan, safeChannelCallback } from '../tracing-channel';
import * as diagnosticsChannel from '../utils/diagnosticsChannel';

interface Agent {
  name: string;
}

interface Runner {
  config: { workflowName?: string };
  on(event: 'agent_handoff', listener: (context: unknown, from: Agent, to: Agent) => void): void;
}

const DEFAULT_WORKFLOW_NAME = 'Agent workflow';

/** The span of each active run, with the span of the agent that took over in its last handoff. */
const agentRuns = /* @__PURE__ */ new WeakMap<Span, Span | undefined>();

const _openAIAgentsIntegration = (() => {
  return {
    name: 'OpenAIAgents',
    setup(client) {
      invokeOrchestrionInstrumentation(client, openaiAgentsModuleNames, instrumentOpenAIAgents, []);

      // The span of the run stays the active one after a handoff, as the async context of a run cannot change midway.
      client.on('prepareSpanScope', spanScope => {
        const agentSpan = spanScope.parentSpan && agentRuns.get(spanScope.parentSpan);
        // `ignoreSpans` can drop the span of an agent, and would drop its children with it.
        if (agentSpan?.isRecording()) {
          spanScope.parentSpan = agentSpan;
        }
      });
    },
  };
}) satisfies IntegrationFn;

function instrumentOpenAIAgents(): void {
  const observedRunners = new WeakSet<Runner>();

  bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.OPENAI_AGENTS_RUN),
    data => {
      const runner = data.self as Runner;
      if (!observedRunners.has(runner)) {
        observedRunners.add(runner);
        runner.on('agent_handoff', (_context, _from, to) => safeChannelCallback(() => handOff(to)));
      }

      // A resumed run continues with the agent of its `RunState`, which can differ from the agent passed.
      const [agent, input] = data.arguments as [Agent, { currentAgent?: Agent } | undefined];
      const { workflowName } = runner.config;
      const span = startAgentSpan(input?.currentAgent ?? agent, {
        [GEN_AI_PIPELINE_NAME]: workflowName === DEFAULT_WORKFLOW_NAME ? undefined : workflowName,
      });
      agentRuns.set(span, undefined);
      return span;
    },
    {
      // A streamed run returns its result before the agents did their work.
      deferSpanEnd: ({ data, end }) => {
        const completed = (data.result as { completed?: Promise<void> } | undefined)?.completed;
        completed?.then(() => end(), end);
        return !!completed;
      },
      beforeSpanEnd: (span, data) => {
        const signal = getRequestSignal(data.arguments[2]);
        const agentSpan = agentRuns.get(span);
        agentRuns.delete(span);
        if ('error' in data || isCallerAbort(signal)) {
          // Replaces the message of the error, which can contain what a tool or the model received.
          span.setStatus(getErrorStatus(signal));
          agentSpan?.setStatus(getErrorStatus(signal));
        }
        agentSpan?.end();
      },
    },
  );
}

function startAgentSpan({ name }: Agent, attributes?: SpanAttributes, parentSpan?: Span): Span {
  return startInactiveSpan({
    name: `invoke_agent ${name}`,
    op: GEN_AI_INVOKE_AGENT,
    parentSpan,
    attributes: {
      [SENTRY_ORIGIN]: 'auto.ai.openai_agents',
      [GEN_AI_OPERATION_NAME]: 'invoke_agent',
      [GEN_AI_AGENT_NAME]: name,
      ...attributes,
    },
  });
}

function handOff(agent: Agent): void {
  const runSpan = getActiveSpan();
  if (!runSpan || !agentRuns.has(runSpan)) {
    return;
  }
  agentRuns.get(runSpan)?.end();
  // Without this, the previous agent would become the parent of the next one.
  agentRuns.set(runSpan, undefined);
  agentRuns.set(runSpan, startAgentSpan(agent, undefined, runSpan));
}

/**
 * Adds tracing for agent runs and handoffs made with the OpenAI Agents SDK (`@openai/agents` >=0.5.0 <1). The model
 * calls of an agent are nested in its span when their client is traced too, for example by `openAIIntegration`.
 * Requires the Sentry runtime hook (`--import`) or a Sentry bundler plugin.
 */
export const openAIAgentsIntegration = /* @__PURE__ */ defineIntegration(_openAIAgentsIntegration);
