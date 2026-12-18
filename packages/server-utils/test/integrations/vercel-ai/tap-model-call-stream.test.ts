import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getMainCarrier, setCurrentClient, spanToJSON, startInactiveSpan } from '@sentry/core';
import { tapModelCallStream } from '../../../src/integrations/vercel-ai/util';
import { getDefaultTestClientOptions, TestClient } from '../../mocks/client';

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
  return { reader, span, onFinal, onError };
}

describe('tapModelCallStream', () => {
  beforeEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
    const client = new TestClient(
      getDefaultTestClientOptions({ dsn: 'https://public@dsn.ingest.sentry.io/1337', tracesSampleRate: 1 }),
    );
    setCurrentClient(client);
    client.init();
  });

  afterEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
  });

  it('fails an attempt that is cancelled after a retryable error chunk', async () => {
    const error = new Error('Overloaded');
    const { reader, onFinal, onError } = tap([{ type: 'stream-start' }, { type: 'error', error }], { close: false });

    await reader.read();
    await reader.read();
    await reader.cancel(new Error('Wrapped by the retry'));

    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    expect(onFinal).not.toHaveBeenCalled();
  });

  it('fails an attempt whose stream ends after an error chunk without a finish chunk', async () => {
    const error = new Error('Overloaded');
    const { reader, onFinal, onError } = tap([{ type: 'stream-start' }, { type: 'error', error }], { close: true });

    while (!(await reader.read()).done);

    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    expect(onFinal).not.toHaveBeenCalled();
  });

  it('enriches a stream that finishes normally after an error chunk', async () => {
    const { reader, span, onFinal, onError } = tap(
      [
        { type: 'error', error: new Error('Could not parse chunk') },
        { type: 'text-delta', id: '0', delta: 'Hello' },
        { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' } },
      ],
      { close: true },
    );

    while (!(await reader.read()).done);

    expect(onFinal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Hello' }));
    expect(onError).not.toHaveBeenCalled();
    expect(spanToJSON(span).status).toBe('ok');
  });

  it.each([
    ['v4/v5', 'error'],
    ['v6+', { unified: 'error', raw: 'error' }],
  ])('marks the span as failed when a %s stream finishes with an error finish reason', async (_, finishReason) => {
    const { reader, span, onFinal } = tap([{ type: 'finish', finishReason }], { close: true });

    while (!(await reader.read()).done);

    expect(onFinal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ finishReason }));
    expect(spanToJSON(span).status).toBe('error');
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
