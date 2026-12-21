import type { GenAiSpanResult } from './span-hooks';

/**
 * Yields the chunks of a streamed AI response unchanged and calls `onChunk` for each of them. `onEnd` runs
 * one time: when the stream ends, when it fails (with the `error` set), or when the caller stops reading it.
 * `readToEnd` is `true` only when the source stream finished on its own.
 * The caller sets the span status and ends the span in `onEnd`.
 */
export async function* traceStream<T>(
  stream: AsyncIterable<T>,
  onChunk: (chunk: T) => void,
  onEnd: (result: GenAiSpanResult<never>, readToEnd: boolean) => void,
): AsyncGenerator<T, void, unknown> {
  const result: GenAiSpanResult<never> = {};
  let readToEnd = false;
  try {
    for await (const chunk of stream) {
      onChunk(chunk);
      yield chunk;
    }
    readToEnd = true;
  } catch (error) {
    result.error = error;
    throw error;
  } finally {
    onEnd(result, readToEnd);
  }
}
