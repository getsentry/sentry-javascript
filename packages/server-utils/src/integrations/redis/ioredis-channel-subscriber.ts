import * as diagnosticsChannel from '../../utils/diagnosticsChannel';
import type { Span, SpanAttributes } from '@sentry/core';
import type { OrchestrionChannelContext } from '../../orchestrion/types';
import { CHANNELS } from '../../orchestrion/channels';
import { bindTracingChannelToSpan } from '../../tracing-channel';
import type { RedisCacheOptions } from './redis-cache';
import { applyCacheResponseAttributes } from './redis-cache';
import { getInjectedRedisConnectionAttributes, startRedisCommandSpan, startRedisConnectSpan } from './redis-spans';
import { defaultDbStatementSerializer } from './redis-statement-serializer';

/** Structural type for the command object ioredis passes to `sendCommand`. */
interface RedisCommand {
  name: string;
  args: Array<string | Buffer>;
}

interface RedisClientLike {
  options?: { host?: string; port?: number };
}

interface IORedisCommandContext extends OrchestrionChannelContext {
  self?: RedisClientLike;
}

function getConnectionAttributes(self: RedisClientLike | undefined): SpanAttributes {
  return getInjectedRedisConnectionAttributes(self?.options?.host, self?.options?.port);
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
  const args = command.args ?? [];
  const statement = defaultDbStatementSerializer(command.name, args);

  return startRedisCommandSpan({
    command: command.name,
    args,
    statement,
    fallbackName: statement,
    connectionAttributes: getConnectionAttributes(data.self),
    cacheOptions,
    onlyIfParent: true,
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
  const connectChannel = diagnosticsChannel.tracingChannel<IORedisCommandContext, IORedisCommandContext>(
    CHANNELS.IOREDIS_CONNECT,
  );

  bindTracingChannelToSpan(commandChannel, data => startIORedisCommandSpan(data, options), {
    beforeSpanEnd(span, data) {
      if (!('error' in data)) {
        applyCacheResponseAttributes(span, data.result);
      }
    },
  });

  bindTracingChannelToSpan(connectChannel, data =>
    startRedisConnectSpan('connect', getConnectionAttributes(data.self), { onlyIfParent: true }),
  );
}
