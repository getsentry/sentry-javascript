import { isObjectLike } from '@sentry/core';
import { safeChannelCallback } from '../../tracing-channel';
import type { ClaudeMessage } from './types';

/** Whether Claude Code sends this message only because of `includePartialMessages`. */
export function isPartialMessage(message: ClaudeMessage): boolean {
  return message.type === 'stream_event' || (message.type === 'system' && message.status === 'requesting');
}

/**
 * Calls `onMessage` for each message the caller reads from a `Query`, and `onEnd` when the caller reaches the end, gets
 * an error, or stops reading. Messages that `isHidden` matches do not reach the caller. Returns `false` when `query`
 * cannot be observed.
 *
 * `Query` hands the same generator to `for await` and to its own `next()`, so the generator is the one place that sees
 * every message. Patching it keeps the `Query` that the caller gets, with its control methods, as it is.
 */
export function observeClaudeMessages(
  query: unknown,
  isHidden: (message: ClaudeMessage) => boolean,
  onMessage: (message: ClaudeMessage) => void,
  onEnd: (error?: unknown) => void,
): boolean {
  if (!isObjectLike(query)) {
    return false;
  }
  const iterable = query as Partial<AsyncGenerator<unknown>>;
  const messages = iterable[Symbol.asyncIterator]?.();
  if (typeof messages?.next !== 'function') {
    return false;
  }

  const next = messages.next.bind(messages);
  messages.next = async (...args) => {
    try {
      let result: IteratorResult<unknown> = await next(...args);
      while (!result.done) {
        const message = result.value as ClaudeMessage;
        safeChannelCallback(() => onMessage(message));
        if (!isHidden(message)) {
          return result;
        }
        result = await next();
      }
      safeChannelCallback(() => onEnd());
      return result;
    } catch (error) {
      safeChannelCallback(() => onEnd(error));
      throw error;
    }
  };

  const stop = messages.return?.bind(messages);
  if (stop) {
    messages.return = value => {
      safeChannelCallback(() => onEnd());
      return stop(value);
    };
  }

  return true;
}
