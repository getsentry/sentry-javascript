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

  // `PiHarness` of Cloudflare's Agents SDK calls the `harness` function of its options to open the
  // Harness. The storage it passes is the one thing that function has to hand to `Harness.open()`.
  const cloudflareAgentNames = new WeakMap<object, string>();
  diagnosticsChannel
    .tracingChannel<OrchestrionChannelContext>(CHANNELS.CLOUDFLARE_PI_HARNESS)
    .start.subscribe(message => {
      const args = (message as OrchestrionChannelContext).arguments;
      const piHarnessOptions = args?.[0];
      if (!args || !isObjectLike(piHarnessOptions)) {
        return;
      }
      const { agentName, harness } = piHarnessOptions;
      if (typeof agentName === 'string' && typeof harness === 'function') {
        args[0] = {
          ...piHarnessOptions,
          harness: (setup: unknown) => {
            if (isObjectLike(setup) && isObjectLike(setup.storage)) {
              cloudflareAgentNames.set(setup.storage, agentName);
            }
            return harness.call(piHarnessOptions, setup);
          },
        };
      }
    });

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
        const agentName = flueAgentName ?? (isObjectLike(args[0]) ? cloudflareAgentNames.get(args[0]) : undefined);
        args[1] = instrumentPiDurableHarnessOptions(
          args[1] as PiHarnessOptions,
          options,
          agentName,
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
 * To group runs into a conversation of your own, call `Sentry.setConversationId()` before you submit an input
 * (`@earendil-works/pi-durable` >=1.4 <2). Agents that run on the `PiHarness` of Cloudflare's Agents SDK
 * (`agents` >=0.35 <1) get the `agentName` you give it.
 *
 * @example
 * ```ts
 * Sentry.setConversationId(ticketKey);
 * await conversation.submit({ type: 'input', content: 'Review the fix.' }, context);
 * ```
 */
export const piDurableIntegration = /* @__PURE__ */ defineIntegration(_piDurableIntegration);
