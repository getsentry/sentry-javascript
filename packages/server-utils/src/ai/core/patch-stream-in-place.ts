export type AsyncIterableStream = { [Symbol.asyncIterator]: () => AsyncIterator<unknown> };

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

  // A `@google/genai` >=2.9 stream is a Proxy whose iterator reads this property again from its target, so read and
  // restore the target's own iterator, never the Proxy's, or it calls itself.
  const ownIterator = Object.getOwnPropertyDescriptor(result, Symbol.asyncIterator)?.value as
    | AsyncIterableStream[typeof Symbol.asyncIterator]
    | undefined;
  const original = ownIterator ?? result[Symbol.asyncIterator];
  result[Symbol.asyncIterator] = () => {
    if (ownIterator) {
      result[Symbol.asyncIterator] = ownIterator;
    } else {
      Reflect.deleteProperty(result, Symbol.asyncIterator);
    }
    return instrument({ [Symbol.asyncIterator]: () => original.call(result) } as AsyncIterable<never>);
  };

  return true;
}
