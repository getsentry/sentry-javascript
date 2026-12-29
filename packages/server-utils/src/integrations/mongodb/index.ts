import * as diagnosticsChannel from '../../utils/diagnosticsChannel';
import type { IntegrationFn } from '@sentry/core';
import { defineIntegration } from '@sentry/core';
import type { MongodbNamespace, MongoV3Topology } from './mongodb-span';
import { getV3CommandOperation, getV3SpanAttributes, getV4SpanAttributes, startMongoSpan } from './mongodb-span';
import type { OrchestrionChannelContext } from '../../orchestrion/types';
import { CHANNELS } from '../../orchestrion/channels';
import { bindTracingChannelToSpan } from '../../tracing-channel';
import { mongodbModuleNames } from '../../orchestrion/config/mongodb';
import { invokeOrchestrionInstrumentation } from '../../orchestrion/instrumentation';

const INTEGRATION_NAME = 'Mongo' as const;

const ORIGIN = 'auto.db.mongo';

/**
 * what orchestrion's transform attaches to a channel context:
 * `self` is the `this`, plus args.
 */
interface MongoChannelContext extends OrchestrionChannelContext {
  arguments: [ns?: MongodbNamespace, command?: Record<string, unknown>, ...rest: unknown[]];
  self?: { address?: string };
}

/** The third argument depends on the operation. */
type V3Arguments<T> = [topology: MongoV3Topology | undefined, ns: string, third?: T, ...rest: unknown[]];

// Details extracted from a v3 wireprotocol call's arguments to build its span.
interface V3CallInfo {
  topology: MongoV3Topology | undefined;
  ns: string;
  command: Record<string, unknown> | undefined;
  operation: string | undefined;
}

// Command doc first-keys whose span the `v3_command` channel must suppress.
// The `insert`/`update`/`remove`/`query`/`getMore` functions call the shared
// `command` function internally. Orchestrion transforms the `command` *source*
// (unlike the vendored OTel patch, which wraps the module's exported reference
// and misses internal calls), so `v3_command` would double-span the ones that
// already have their own dedicated channel (`v3_insert`/`update`/`remove`/
// `query`/`get_more`) without this guard.
//
// `killCursors` has no dedicated channel, but is suppressed too for OTel
// parity: OTel wraps `wireprotocol/index.js`'s `command` property, which never
// intercepts `kill_cursors.js`'s direct `require('./command')` call — so OTel
// emits no killCursors span, and neither should we.
const V3_DEDICATED_COMMANDS = new Set(['insert', 'update', 'delete', 'find', 'getMore', 'killCursors']);

const _mongoIntegration = (() => {
  return {
    name: INTEGRATION_NAME,
    setup(client) {
      invokeOrchestrionInstrumentation(client, mongodbModuleNames, instrumentMongodb, []);
    },
  };
}) satisfies IntegrationFn;

function instrumentMongodb(): void {
  subscribeV4Command();
  subscribeV4Checkout();
  subscribeV3Wireprotocol();
}

/**
 * `Connection.prototype.command` (mongodb >=4.0) one span per command.
 * Handles both the >=6.4 promise form and the >=4.0 <6.4 callback form
 * (both publish to this channel).
 */
function subscribeV4Command(): void {
  bindTracingChannelToSpan(diagnosticsChannel.tracingChannel<MongoChannelContext>(CHANNELS.MONGODB_COMMAND), data => {
    const args = data.arguments;
    const ns = args[0];
    const cmd = args[1];
    // Skip handshake/heartbeat commands (matches otel).
    if (!ns || !cmd || typeof cmd !== 'object' || cmd.ismaster || cmd.hello) {
      return undefined;
    }
    const operation = Object.keys(cmd)[0];
    return startMongoSpan(getV4SpanAttributes(data.self, ns, cmd, operation, ORIGIN));
  });
}

/**
 * `ConnectionPool.prototype.checkOut` (mongodb 4.0 - 6.3, callback form).
 * Creates no span (`getSpan` returns `undefined`) but the binding re-runs
 * the checkout callback under the caller's captured context, so the pooled
 * `command()` invoked inside it re-inherits the active span.
 */
function subscribeV4Checkout(): void {
  bindTracingChannelToSpan(diagnosticsChannel.tracingChannel(CHANNELS.MONGODB_CHECKOUT), () => undefined);
}

/**
 * mongodb >=3.3 <4 had no unified `command`; each operation is a separate
 * `lib/core/wireprotocol` function with its own argument layout, so each
 * channel extracts topology/namespace/command/op differently before building
 * the span.
 */
function subscribeV3Wireprotocol(): void {
  for (const operation of ['insert', 'update', 'remove'] as const) {
    const channel =
      operation === 'insert'
        ? CHANNELS.MONGODB_V3_INSERT
        : operation === 'update'
          ? CHANNELS.MONGODB_V3_UPDATE
          : CHANNELS.MONGODB_V3_REMOVE;
    bindV3<Record<string, unknown>[]>(channel, args => ({
      topology: args[0],
      ns: args[1],
      command: args[2]?.[0],
      operation,
    }));
  }

  // `command`(server, ns, cmd, options, callback) operation derived from the
  // command doc. Skips commands that have a dedicated channel. See set above.
  bindV3<Record<string, unknown>>(CHANNELS.MONGODB_V3_COMMAND, args => {
    const command = args[2];
    const type = command ? Object.keys(command)[0] : undefined;
    if (type && V3_DEDICATED_COMMANDS.has(type)) {
      return undefined;
    }
    return {
      topology: args[0],
      ns: args[1],
      command,
      operation: command ? getV3CommandOperation(command) : undefined,
    };
  });

  // `query`(server, ns, cmd, cursorState, options, callback). a find.
  bindV3<Record<string, unknown>>(CHANNELS.MONGODB_V3_QUERY, args => ({
    topology: args[0],
    ns: args[1],
    command: args[2],
    operation: 'find',
  }));

  // `getMore`(server, ns, cursorState, batchSize, options, callback)
  // command doc is `cursorState.cmd`.
  bindV3<{ cmd?: Record<string, unknown> }>(CHANNELS.MONGODB_V3_GET_MORE, args => ({
    topology: args[0],
    ns: args[1],
    command: args[2]?.cmd,
    operation: 'getMore',
  }));
}

function bindV3<T>(channelName: string, extract: (args: V3Arguments<T>) => V3CallInfo | undefined): void {
  const channel = diagnosticsChannel.tracingChannel<OrchestrionChannelContext & { arguments: V3Arguments<T> }>(
    channelName,
  );
  bindTracingChannelToSpan(channel, data => {
    const args = data.arguments;
    const info = extract(args);
    if (!info || typeof info.ns !== 'string') {
      return undefined;
    }
    return startMongoSpan(getV3SpanAttributes(info.ns, info.topology, info.command, info.operation, ORIGIN));
  });
}

/**
 * Adds tracing for operations run with the `mongodb` driver (>=3.3.0 <9). Query values are scrubbed. Requires the
 * Sentry runtime hook (`--import`) or a Sentry bundler plugin.
 */
export const mongoIntegration = /* @__PURE__ */ defineIntegration(_mongoIntegration);
