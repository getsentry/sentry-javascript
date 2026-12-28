import type { GenAiSpanResult } from './span-hooks';

/** Which drain path owns accumulation. See {@link traceEventStream}. */
type StreamConsumer = 'iterator' | 'reader';

export type AsyncIterableStream = { [Symbol.asyncIterator]: () => AsyncIterator<unknown> };

interface StreamReaderLike {
  read: () => Promise<{ done: boolean; value?: unknown }>;
  cancel?: (reason?: unknown) => Promise<unknown>;
}

interface ReadableStreamLike {
  getReader?: (...args: unknown[]) => StreamReaderLike;
  cancel?: (reason?: unknown) => Promise<unknown>;
  tee?: () => unknown;
  pipeTo?: (destination: unknown, options?: unknown) => Promise<unknown>;
  pipeThrough?: (transform: unknown, options?: unknown) => unknown;
}

/** Whether a value can be drained with `for await`. */
export function isAsyncIterable(value: unknown): value is AsyncIterableStream {
  return !!value && typeof (value as AsyncIterableStream)[Symbol.asyncIterator] === 'function';
}

async function* instrumentIterator(
  iterate: () => AsyncIterator<unknown>,
  onChunk: (chunk: unknown) => void,
  claim: (consumer: StreamConsumer) => boolean,
  settle: (error?: unknown) => void,
): AsyncGenerator<unknown, void, unknown> {
  try {
    for await (const event of { [Symbol.asyncIterator]: iterate }) {
      if (claim('iterator')) {
        onChunk(event);
      }
      yield event;
    }
  } catch (error) {
    settle(error);
    throw error;
  } finally {
    settle();
  }
}

function wrapReader(
  reader: StreamReaderLike,
  onChunk: (chunk: unknown) => void,
  claim: (consumer: StreamConsumer) => boolean,
  settle: (error?: unknown) => void,
  markCancelled: () => void,
): StreamReaderLike {
  // Captured before the proxy exists so the wrappers below call the real reader, not themselves.
  const originalRead = reader.read;
  const originalCancel = reader.cancel;
  const read = (): Promise<{ done: boolean; value?: unknown }> => originalRead.call(reader);
  const cancel =
    typeof originalCancel === 'function'
      ? (reason?: unknown): Promise<unknown> => originalCancel.call(reader, reason)
      : undefined;

  return new Proxy(reader, {
    get(target: StreamReaderLike, prop: string | symbol): unknown {
      if (prop === 'read') {
        return async (): Promise<{ done: boolean; value?: unknown }> => {
          try {
            const result = await read();
            if (result.done) {
              settle();
            } else if (claim('reader')) {
              onChunk(result.value);
            }
            return result;
          } catch (error) {
            settle(error);
            throw error;
          }
        };
      }

      if (prop === 'cancel' && cancel) {
        return async (reason?: unknown): Promise<unknown> => {
          markCancelled();
          try {
            return await cancel(reason);
          } finally {
            settle();
          }
        };
      }

      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * A stream that pulls through `readable`'s instrumented reader.
 *
 * `tee`, `pipeTo` and `pipeThrough` acquire their reader through internal slots rather than by
 * calling the public `getReader`, so patching that method alone leaves them uninstrumented: the
 * chunks bypass accumulation and the span is never ended. Handing them this stream instead routes
 * them back through the wrapped reader, so there is still exactly one accumulating consumer.
 *
 * Same idea as `monitorStream` in `@sentry/deno`, with two deliberate differences: chunks are pulled
 * on demand rather than drained in a `start` loop, so backpressure still reaches the source, and
 * `cancel` is forwarded (the hole #24054 fixed there) so the source stops producing when the
 * consumer disconnects.
 */
function instrumentedSource(readable: ReadableStreamLike): ReadableStream<unknown> {
  // The patched `getReader`, so reads are accumulated and the span is ended by the shared logic.
  // oxlint-disable-next-line typescript/no-non-null-assertion -- only called when `getReader` is a function
  const reader = readable.getReader!();

  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      controller.enqueue(value);
    },
    async cancel(reason) {
      await reader.cancel?.(reason);
    },
  });
}

/**
 * Observes a streamed AI response that is a `ReadableStream`, in place: calls `onChunk` for each chunk and
 * `onEnd` one time, when the stream ends, when it fails (with the `error` set), or when the caller stops
 * reading or cancels it. The caller sets the span status and ends the span in `onEnd`.
 *
 * The stream is patched rather than replaced because the caller is entitled to the whole `ReadableStream`
 * API, and a bare async generator (see `traceStream`) would drop `getReader`, `tee`, `pipeTo` and the rest.
 *
 * Both `for await` and `getReader()` are valid ways to drain a `ReadableStream`, and an SDK's iterator
 * polyfill can read through `getReader()`, so both are wrapped. The first path to see a chunk claims it and
 * the other stays a pass-through, which keeps a chunk from being counted twice when one path drives the
 * other.
 *
 * Returns `false` for a value that is not a stream, leaving it untouched.
 */
export function traceEventStream(
  stream: unknown,
  onChunk: (chunk: unknown) => void,
  onEnd: (result: GenAiSpanResult<never>) => void,
): boolean {
  if (!isAsyncIterable(stream)) {
    return false;
  }

  let consumer: StreamConsumer | undefined;
  let settled = false;
  let cancelled = false;

  const claim = (candidate: StreamConsumer): boolean => {
    consumer ??= candidate;
    return consumer === candidate;
  };

  // Set synchronously when the caller asks to cancel, before the underlying cancel is awaited.
  // Cancelling can reject an in-flight `read()` (it aborts the HTTP body the stream reads from), and
  // that rejection would otherwise reach `settle` first and record a deliberate abort as a failure.
  const markCancelled = (): void => {
    cancelled = true;
  };

  const settle = (error?: unknown): void => {
    if (settled) {
      return;
    }
    settled = true;
    onEnd(error !== undefined && !cancelled ? { error } : {});
  };

  const iterate = stream[Symbol.asyncIterator].bind(stream);
  const instrumented = instrumentIterator(iterate, onChunk, claim, settle);
  stream[Symbol.asyncIterator] = () => instrumented;

  const readable = stream as ReadableStreamLike;

  if (typeof readable.getReader === 'function') {
    const getReader = readable.getReader.bind(readable);
    readable.getReader = (...args: unknown[]) => wrapReader(getReader(...args), onChunk, claim, settle, markCancelled);
  }

  if (typeof readable.cancel === 'function') {
    const cancel = readable.cancel.bind(readable);
    readable.cancel = async (reason?: unknown): Promise<unknown> => {
      markCancelled();
      try {
        return await cancel(reason);
      } finally {
        settle();
      }
    };
  }

  // Only patched when `getReader` is present, since that is what `instrumentedSource` pulls through.
  if (typeof readable.getReader === 'function') {
    if (typeof readable.tee === 'function') {
      readable.tee = () => instrumentedSource(readable).tee();
    }

    if (typeof readable.pipeTo === 'function') {
      readable.pipeTo = (destination: unknown, options?: unknown) =>
        instrumentedSource(readable).pipeTo(destination as WritableStream<unknown>, options as StreamPipeOptions);
    }

    if (typeof readable.pipeThrough === 'function') {
      readable.pipeThrough = (transform: unknown, options?: unknown) =>
        instrumentedSource(readable).pipeThrough(
          transform as ReadableWritablePair<unknown, unknown>,
          options as StreamPipeOptions,
        );
    }
  }

  return true;
}
