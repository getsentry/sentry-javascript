import { AsyncResource } from 'node:async_hooks';
import * as diagnosticsChannel from '../../utils/diagnosticsChannel';
import {
  DB_OPERATION_NAME,
  DB_QUERY_TEXT,
  DB_SYSTEM_NAME,
  SENTRY_KIND,
  SENTRY_OP,
  SERVER_ADDRESS,
  SERVER_PORT,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { DB_QUERY, DB } from '@sentry/conventions/op';
import type { Span, SpanAttributes } from '@sentry/core';
import { startInactiveSpan } from '@sentry/core';
import type { OrchestrionChannelContext } from '../../orchestrion/types';
import { CHANNELS } from '../../orchestrion/channels';
import { bindTracingChannelToSpan } from '../../tracing-channel';
import type { RedisCacheOptions } from './redis-cache';
import { applyCacheResponseAttributes, getRedisCacheAttributes } from './redis-cache';
import { getRedisQueryNaming } from './redis-span-name';
import { defaultDbStatementSerializer } from './redis-statement-serializer';

const ORIGIN = 'auto.db.redis';

const DB_SYSTEM_VALUE_REDIS = 'redis';

/** Structural type for the command object ioredis passes to `sendCommand`. */
interface RedisCommand {
  name: string;
  args: Array<string | Buffer>;
  resolve: (result: unknown) => void;
  reject: (error: unknown) => void;
  promise?: Promise<unknown>;
}

interface RedisClientLike {
  options?: { host?: string; port?: number };
}

interface IORedisCommandContext extends OrchestrionChannelContext {
  self?: RedisClientLike;
}

interface CommandOutcome {
  result?: unknown;
  error?: unknown;
}

interface CommandState {
  /** Set once the command settled. */
  outcome?: CommandOutcome;
  onSettle?: (outcome: CommandOutcome) => void;
}

function getConnectionOptions(self: RedisClientLike | undefined): { host?: string; port?: number } {
  return { host: self?.options?.host, port: self?.options?.port };
}

function connectionAttributes(host: string | undefined, port: number | undefined): Record<string, unknown> {
  return {
    [DB_SYSTEM_NAME]: DB_SYSTEM_VALUE_REDIS,
    ...(host != null ? { [SERVER_ADDRESS]: host } : {}),
    ...(port != null ? { [SERVER_PORT]: port } : {}),
    [SENTRY_ORIGIN]: ORIGIN,
  };
}

// ioredis re-enters `sendCommand` with the same command object when it drains
// the offline queue on connect which leads to duplicate spans.
// Track commands we've already traced so each logical command produces one span.
const tracedCommands = new WeakSet<object>();

const commandStates = new WeakMap<RedisCommand, CommandState>();

/**
 * Tracks when a command settles. This wraps the command's own `resolve` and `reject` because a handler on its promise
 * would mark the promise as handled, and hide errors that the user does not handle.
 */
function trackCommand(command: RedisCommand): void {
  const state: CommandState = {};
  commandStates.set(command, state);
  const { resolve, reject, promise } = command;
  // ioredis rejects in the async context of the socket. On Node 24+, an unhandled rejection would then be reported with
  // the scope that was active when the connection opened, not when the command was created.
  const callerContext = new AsyncResource('SentryIORedisCommand');

  const settle = (outcome: CommandOutcome): void => {
    if (!state.outcome) {
      state.outcome = outcome;
      state.onSettle?.(outcome);
    }
  };

  command.resolve = result => {
    // Calls `reject` if ioredis cannot transform the result.
    resolve.call(command, result);
    settle({ result });
  };
  command.reject = error => {
    try {
      callerContext.runInAsyncScope(reject, command, error);
    } catch {
      // workerd throws if the reply arrives in another request than the one that created the command.
      reject.call(command, error);
    }
    // ioredis 5 replaces the promise of a script command with one that sends the script again after this error. The app
    // does not see the error, and the second command has its own span.
    const isRetriedScript = command.promise !== promise && String(error).includes('NOSCRIPT');
    settle(isRetriedScript ? {} : { error });
  };
}

/**
 * Builds the db span for an `orchestrion:ioredis:command` payload, or returns `undefined` to skip
 * it: for a non-command payload, or the offline-queue re-send of an already-traced command.
 *
 * Exported for unit testing.
 */
export function startIORedisCommandSpan(
  data: IORedisCommandContext,
  cacheOptions: RedisCacheOptions,
): Span | undefined {
  const command = data.arguments?.[0] as RedisCommand | undefined;
  if (!command || typeof command !== 'object') {
    return undefined;
  }
  // guard against duplicate spans
  if (tracedCommands.has(command)) {
    return undefined;
  }
  tracedCommands.add(command);
  // The app can create a command before `Sentry.init()`.
  if (!commandStates.has(command)) {
    trackCommand(command);
  }
  const { host, port } = getConnectionOptions(data.self);
  const statement = defaultDbStatementSerializer(command.name, command.args ?? []);
  const { streamedName, attributes: namingAttributes } = getRedisQueryNaming(command.name, command.args ?? [], {
    host,
    port,
  });
  const attributes: SpanAttributes = {
    [SENTRY_KIND]: 'client',
    ...connectionAttributes(host, port),
    [SENTRY_OP]: DB_QUERY,
    [DB_OPERATION_NAME]: command.name,
    ...namingAttributes,
    [DB_QUERY_TEXT]: statement,
  };
  const cacheProperties = getRedisCacheAttributes(command.name, command.args ?? [], attributes, cacheOptions);

  return startInactiveSpan({
    name: cacheProperties?.name ?? streamedName ?? statement,
    onlyIfParent: true,
    attributes: { ...attributes, ...cacheProperties?.attributes },
  });
}

/**
 * Subscribes to `orchestrion:ioredis:command` / `:connect` (injected into ioredis' `<5.11.0`
 * `sendCommand`/`connect`) and creates db spans matching `@opentelemetry/instrumentation-ioredis`.
 * ioredis `>=5.11.0` publishes its own `ioredis:*` diagnostics_channel, handled by the native
 * subscriber in `redis-dc-subscriber.ts` instead.
 */
export function instrumentIoredis(options: RedisCacheOptions): void {
  const commandChannel = diagnosticsChannel.tracingChannel<IORedisCommandContext, IORedisCommandContext>(
    CHANNELS.IOREDIS_COMMAND,
  );
  const commandPromiseChannel = diagnosticsChannel.tracingChannel<OrchestrionChannelContext>(
    CHANNELS.IOREDIS_COMMAND_PROMISE,
  );
  const connectChannel = diagnosticsChannel.tracingChannel<IORedisCommandContext, IORedisCommandContext>(
    CHANNELS.IOREDIS_CONNECT,
  );

  // A cluster replaces `reject` to retry a command, e.g. after a `MOVED` error. The command must be tracked before that,
  // or the first error looks like the outcome of the command.
  commandPromiseChannel.end.subscribe(data => {
    trackCommand((data as OrchestrionChannelContext).self as RedisCommand);
  });

  bindTracingChannelToSpan(commandChannel, data => startIORedisCommandSpan(data, options), {
    beforeSpanEnd(span, data) {
      const outcome = commandStates.get(data.arguments[0] as RedisCommand)?.outcome;
      if (outcome && !('error' in outcome)) {
        applyCacheResponseAttributes(span, outcome.result);
      }
    },
    deferSpanEnd({ data, end }) {
      const state = commandStates.get(data.arguments[0] as RedisCommand);
      // If `sendCommand` threw, the command may never settle.
      if ('error' in data || !state) {
        return false;
      }

      // Do not set `data.result` here. The app gets that value if the command settles before `sendCommand` returns.
      const onSettle = (outcome: CommandOutcome): void => end(outcome.error);

      // The command can settle before `sendCommand` returns, e.g. if the connection is closed.
      if (state.outcome) {
        onSettle(state.outcome);
      } else {
        state.onSettle = onSettle;
      }
      return true;
    },
  });

  bindTracingChannelToSpan(connectChannel, data => {
    const { host, port } = getConnectionOptions(data.self);
    return startInactiveSpan({
      name: 'connect',
      onlyIfParent: true,
      attributes: {
        [SENTRY_KIND]: 'client',
        ...connectionAttributes(host, port),
        [SENTRY_OP]: DB,
      },
    });
  });
}
