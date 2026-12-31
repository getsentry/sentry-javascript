import { describe, expect, it, vi } from 'vitest';
import { patchQuery } from '../../../../../src/ai/claude-agent-sdk/query';
import { createRun } from '../../../../../src/ai/claude-agent-sdk/run';

type Query = Parameters<typeof patchQuery>[0];

function patchedQuery(messages: unknown[], now?: () => number): { query: Query; close: ReturnType<typeof vi.fn> } {
  const source = (async function* () {
    yield* messages;
  })();
  const close = vi.fn();
  const query = { next: () => source.next(), [Symbol.asyncIterator]: () => source, close } as unknown as Query;
  patchQuery(query, createRun({}, {}, now), true);
  return { query, close };
}

describe('patchQuery', () => {
  it('keeps the order of messages when the app calls `next()` again before the last call settles', async () => {
    const { query } = patchedQuery([{ type: 'stream_event' }, { type: 'a' }, { type: 'b' }]);

    const results = await Promise.all([query.next(), query.next()]);

    expect(results.map(result => result.value)).toEqual([{ type: 'a' }, { type: 'b' }]);
  });

  it('keeps the query working when the instrumentation throws', async () => {
    let calls = 0;
    const { query, close } = patchedQuery([{ type: 'a' }], () => {
      if (calls++ > 0) {
        throw new Error('span state broke');
      }
      return 1;
    });

    await expect(query.next()).resolves.toEqual({ done: false, value: { type: 'a' } });
    (query.close as () => void)();

    expect(close).toHaveBeenCalledTimes(1);
  });
});
