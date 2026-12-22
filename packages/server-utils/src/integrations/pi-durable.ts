import * as diagnosticsChannel from '../utils/diagnosticsChannel';
import type { IntegrationFn } from '@sentry/core';
import { debug, defineIntegration, isObjectLike } from '@sentry/core';
import type { PiDurableOptions } from '../ai/pi-durable';
import { endRunsOnClose, instrumentPiDurableHarnessOptions } from '../ai/pi-durable';
import { FLUE_ORIGIN } from '../ai/flue/constants';
import { PI_DURABLE_INTEGRATION_NAME } from '../ai/pi-durable/constants';
import { markBuiltInTool } from '../ai/pi-durable/tools';
import type { PiHarnessOptions } from '../ai/pi-durable/types';
import { DEBUG_BUILD } from '../debug-build';
import type { OrchestrionChannelContext } from '../orchestrion/types';
import { CHANNELS } from '../orchestrion/channels';
import { piDurableModuleNames } from '../orchestrion/config/pi-durable';
import { invokeOrchestrionInstrumentation } from '../orchestrion/instrumentation';

const _piDurableIntegration = ((options: PiDurableOptions = {}) => {
  return {
    name: PI_DURABLE_INTEGRATION_NAME,
    setup(client) {
      // Subscribing opens no span; spans open later, inside task phases.
      invokeOrchestrionInstrumentation(client, piDurableModuleNames, instrumentPiDurable, [options], {
        requiresTracingChannelBinding: false,
      });
    },
  };
}) satisfies IntegrationFn;

function instrumentPiDurable(options: PiDurableOptions): void {
  const harnessOpen = diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.PI_DURABLE_HARNESS_OPEN);

  // Flue 3 runs each agent instance on a Harness. `FlueInstance.harnessOptions(setup)` returns the
  // options it then opens that Harness with, and `setup` holds the name of the instance's agent.
  const flueAgentNames = new WeakMap<object, string>();
  diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(CHANNELS.FLUE_HARNESS_OPTIONS).end.subscribe(message => {
    const { arguments: args, result } = message as OrchestrionChannelContext;
    const setup = args?.[0];
    const agentName = isObjectLike(setup) && isObjectLike(setup.options) ? setup.options.agentName : undefined;
    if (typeof agentName === 'string' && isObjectLike(result)) {
      flueAgentNames.set(result, agentName);
    }
  });

  harnessOpen.start.subscribe(message => {
    const args = (message as OrchestrionChannelContext).arguments;
    try {
      if (args && isObjectLike(args[1])) {
        // The spans and errors of a Harness that Flue opened get the Flue origin, as with Flue 2.
        const flueAgentName = flueAgentNames.get(args[1]);
        args[1] = instrumentPiDurableHarnessOptions(
          args[1] as PiHarnessOptions,
          options,
          flueAgentName,
          flueAgentName === undefined ? undefined : FLUE_ORIGIN,
        );
      }
    } catch (error) {
      DEBUG_BUILD && debug.error('[instrumentation:pi-durable] failed to instrument Harness options', error);
    }
  });

  harnessOpen.asyncEnd.subscribe(message => {
    const { arguments: args, result } = message as OrchestrionChannelContext;
    try {
      if (args && isObjectLike(args[1])) {
        endRunsOnClose(args[1], result);
      }
    } catch (error) {
      DEBUG_BUILD && debug.error('[instrumentation:pi-durable] failed to observe Harness close', error);
    }
  });

  diagnosticsChannel
    .tracingChannel<OrchestrionChannelContext>(CHANNELS.PI_DURABLE_CODING_TOOL)
    .end.subscribe(message => markBuiltInTool((message as OrchestrionChannelContext).result));
}

/**
 * Adds tracing for pi-durable (`@earendil-works/pi-durable` >=1 <2, experimental API) agent runs and their tool calls.
 * Model calls are traced by `piAiIntegration`. Requires the Sentry runtime hook (`--import`) or a Sentry bundler
 * plugin.
 *
 * To name the agent of a Harness, or to group its runs into a conversation of your own, add a `sentry` key to the
 * options of `Harness.open()`. Each value is a string, or a function that is called once per run.
 *
 * @example
 * ```ts
 * const options = {
 *   models,
 *   registry,
 *   sentry: { agentName: 'reviewer', conversationId: ticketKey },
 * };
 * const harness = await Harness.open(storage, options, context);
 * ```
 */
export const piDurableIntegration = /* @__PURE__ */ defineIntegration(_piDurableIntegration);
