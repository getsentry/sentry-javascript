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
}

interface RedisClientLike {
  options?: { host?: string; port?: number };
}

interface IORedisCommandContext extends OrchestrionChannelContext {
  self?: RedisClientLike;
  /** Set once the command settled. */
  _sentrySettled?: { error?: unknown };
  /** Set once the span can be ended. */
  _sentryEndSpan?: (error?: unknown) => void;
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
 * Ends the span when the command settles. This wraps the command's own `resolve` and `reject` because a handler on its
 * promise would mark the promise as handled, and hide errors that the user does not handle.
 */
function endSpanOnSettle(data: IORedisCommandContext): void {
  const command = data.arguments[0] as RedisCommand;
  const { resolve, reject } = command;

  const settle = (error?: unknown): void => {
    data._sentrySettled = { error };
    data._sentryEndSpan?.(error);
  };

  command.resolve = result => {
    data.result = result;
    settle();
    resolve.call(command, result);
  };
  command.reject = error => {
    settle(error);
    reject.call(command, error);
  };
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
  const connectChannel = diagnosticsChannel.tracingChannel<IORedisCommandContext, IORedisCommandContext>(
    CHANNELS.IOREDIS_CONNECT,
  );

  bindTracingChannelToSpan(
    commandChannel,
    data => {
      const span = startIORedisCommandSpan(data, options);
      if (span) {
        endSpanOnSettle(data);
      }
      return span;
    },
    {
      beforeSpanEnd(span, data) {
        if (!('error' in data)) {
          applyCacheResponseAttributes(span, data.result);
        }
      },
      deferSpanEnd({ data, end }) {
        // `sendCommand` threw, so the command may never settle.
        if ('error' in data) {
          return false;
        }

        // The command can settle before `sendCommand` returns, e.g. if the connection is closed.
        if (data._sentrySettled) {
          end(data._sentrySettled.error);
        } else {
          data._sentryEndSpan = end;
        }
        return true;
      },
    },
  );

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
