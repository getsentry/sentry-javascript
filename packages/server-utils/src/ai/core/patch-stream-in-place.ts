export type AsyncIterableStream = { [Symbol.asyncIterator]: (...args: unknown[]) => AsyncIterator<unknown> };

/** Whether a value can be drained with `for await`. */
export function isAsyncIterable(value: unknown): value is AsyncIterableStream {
  return !!value && typeof (value as AsyncIterableStream)[Symbol.asyncIterator] === 'function';
}

/**
 * Patches the async iterator of a streamed SDK result in place, so the caller keeps the SDK's own stream object.
 * `instrument` wraps the first read. Later reads reach the SDK, which throws for a consumed stream.
 *
 * Returns `false` when the result is not a stream, which leaves ending the span to the caller.
 */
export function patchStreamInPlace(
  result: unknown,
  instrument: (source: AsyncIterable<never>) => AsyncIterator<unknown>,
): boolean {
  if (!isAsyncIterable(result)) {
    return false;
  }

  // A `@google/genai` >=2.9 stream is a Proxy whose iterator reads this property again from its target, so restore the
  // target's own iterator, never the Proxy's, or it calls itself.
  const ownIterator = Object.getOwnPropertyDescriptor(result, Symbol.asyncIterator)?.value as
    | AsyncIterableStream[typeof Symbol.asyncIterator]
    | undefined;
  result[Symbol.asyncIterator] = function (this: AsyncIterableStream, ...args) {
    if (ownIterator) {
      result[Symbol.asyncIterator] = ownIterator;
    } else {
      Reflect.deleteProperty(result, Symbol.asyncIterator);
    }
    // Read from `this`, since that Proxy's own iterator drops the options of `values({ preventCancel: true })`.
    return instrument({ [Symbol.asyncIterator]: () => this[Symbol.asyncIterator](...args) } as AsyncIterable<never>);
  };

  return true;
}
