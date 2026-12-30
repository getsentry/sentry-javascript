import {
  DB_OPERATION_BATCH_SIZE,
  DB_OPERATION_NAME,
  DB_QUERY_TEXT,
  DB_SYSTEM_NAME,
  SENTRY_KIND,
  SENTRY_OP,
  SENTRY_ORIGIN,
  SERVER_ADDRESS,
  SERVER_PORT,
} from '@sentry/conventions/attributes';
import { DB, DB_QUERY } from '@sentry/conventions/op';
import type { Span, SpanAttributes } from '@sentry/core';
import { startInactiveSpan } from '@sentry/core';
import type { RedisCacheOptions, RedisCommandArgs } from './redis-cache';
import { getRedisCacheAttributes } from './redis-cache';
import { getRedisQueryNaming } from './redis-span-name';

/** The attributes that every redis span of a connection has. */
export function getRedisConnectionAttributes(
  origin: string,
  host: string | undefined,
  port: number | undefined,
): SpanAttributes {
  return {
    [SENTRY_ORIGIN]: origin,
    [DB_SYSTEM_NAME]: 'redis',
    ...(host != null ? { [SERVER_ADDRESS]: host } : {}),
    ...(port != null ? { [SERVER_PORT]: port } : {}),
  };
}

/** Like {@link getRedisConnectionAttributes}, for the clients that we instrument with injected channels. */
export function getInjectedRedisConnectionAttributes(
  host: string | undefined,
  port: number | undefined,
): SpanAttributes {
  return { [SENTRY_KIND]: 'client', ...getRedisConnectionAttributes('auto.db.redis', host, port) };
}

interface RedisCommandSpanOptions {
  command: string;
  args: RedisCommandArgs;
  /** The command with its arguments, without sensitive values. */
  statement: string;
  /** Names the span when it is not a cache span and span streaming is off. */
  fallbackName: string;
  connectionAttributes: SpanAttributes;
  cacheOptions: RedisCacheOptions;
  onlyIfParent?: boolean;
}

export function startRedisCommandSpan({
  command,
  args,
  statement,
  fallbackName,
  connectionAttributes,
  cacheOptions,
  onlyIfParent,
}: RedisCommandSpanOptions): Span {
  const { streamedName, attributes: namingAttributes } = getRedisQueryNaming(command, args, {
    host: connectionAttributes[SERVER_ADDRESS],
    port: connectionAttributes[SERVER_PORT],
  });
  const cacheProperties = getRedisCacheAttributes(command, args, connectionAttributes, cacheOptions);

  return startInactiveSpan({
    name: cacheProperties?.name ?? streamedName ?? fallbackName,
    onlyIfParent,
    attributes: {
      ...connectionAttributes,
      [SENTRY_OP]: DB_QUERY,
      [DB_OPERATION_NAME]: command,
      ...namingAttributes,
      [DB_QUERY_TEXT]: statement,
      ...cacheProperties?.attributes,
    },
  });
}

/** A span for a whole `MULTI` or pipeline. */
export function startRedisBatchSpan(
  operation: string,
  batchSize: number | undefined,
  connectionAttributes: SpanAttributes,
): Span {
  return startInactiveSpan({
    name: operation,
    attributes: {
      ...connectionAttributes,
      [SENTRY_OP]: DB_QUERY,
      [DB_OPERATION_NAME]: operation,
      // should only include batch size greater than 1,
      // or else it isn't properly considered a "batch"
      ...(Number(batchSize) > 1 ? { [DB_OPERATION_BATCH_SIZE]: batchSize } : {}),
    },
  });
}

export function startRedisConnectSpan(
  name: string,
  connectionAttributes: SpanAttributes,
  options: { onlyIfParent?: boolean } = {},
): Span {
  return startInactiveSpan({ ...options, name, attributes: { ...connectionAttributes, [SENTRY_OP]: DB } });
}
