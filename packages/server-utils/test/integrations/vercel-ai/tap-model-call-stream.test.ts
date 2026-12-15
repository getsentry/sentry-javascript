import { describe, expect, it, vi } from 'vitest';
import { startInactiveSpan } from '@sentry/core';
import { tapModelCallStream } from '../../../src/integrations/vercel-ai/util';

function sourceStream(chunks: unknown[], { close }: { close: boolean }): ReadableStream<unknown> {
  return new ReadableStream({
    start(controller) {
      chunks.forEach(chunk => controller.enqueue(chunk));
      if (close) {
        controller.close();
      }
    },
  });
}

function tap(chunks: unknown[], { close }: { close: boolean }) {
  const onFinal = vi.fn();
  const onError = vi.fn();
  const span = startInactiveSpan({ name: 'doStream' });
  const reader = tapModelCallStream(span, sourceStream(chunks, { close }), onFinal, onError).getReader();
  return { reader, onFinal, onError };
}

describe('tapModelCallStream', () => {
  it('fails an attempt that is cancelled after a retryable error chunk', async () => {
    const error = new Error('Overloaded');
    const { reader, onFinal, onError } = tap([{ type: 'stream-start' }, { type: 'error', error }], { close: false });

    await reader.read();
    await reader.read();
    await reader.cancel(new Error('Wrapped by the retry'));

    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    expect(onFinal).not.toHaveBeenCalled();
  });

  it('fails a stream that drains after an error chunk', async () => {
    const error = new Error('Overloaded');
    const { reader, onFinal, onError } = tap(
      [
        { type: 'error', error },
        { type: 'finish', finishReason: 'error' },
      ],
      { close: true },
    );

    while (!(await reader.read()).done);

    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    expect(onFinal).not.toHaveBeenCalled();
  });

  it.each([
    ['without a reason', undefined],
    ['with an Error reason', new Error('Client disconnected.')],
  ])('finalizes with the partial output when the consumer cancels %s', async (_, reason) => {
    const { reader, onFinal, onError } = tap([{ type: 'text-delta', id: '0', delta: 'Hel' }], { close: false });

    await reader.read();
    await reader.cancel(reason);

    expect(onFinal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Hel' }));
    expect(onError).not.toHaveBeenCalled();
  });
});
