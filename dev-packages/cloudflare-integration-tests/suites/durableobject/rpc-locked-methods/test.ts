import { HTTP_SERVER, RPC } from '@sentry/conventions/op';
import { expect, it } from 'vitest';
import { createRunner } from '../../../runner';
import { getSpanOp } from '../../../spanUtils';

// The SDK cannot replace such a method on the prototype, so its wrapper is on an object in front of
// the prototype. This must hold in the runtime: it finds the wrapper there and calls it with the
// instance as receiver.
it('instruments an RPC method that is neither writable nor configurable', async ({ signal }) => {
  const runner = createRunner(__dirname).start(signal);

  const spansPromise = runner.collectStreamedSpans(
    spansOfTrace => spansOfTrace.filter(span => span.is_segment).length === 2,
  );

  const response = await runner.makeRequest<{ calls: number; args: unknown[] }>('get', '/');
  // The method gets no trace metadata argument, and its private state works.
  expect(response).toEqual({ calls: 1, args: ['a'] });

  const segmentSpans = (await spansPromise).filter(span => span.is_segment);
  const workerSpan = segmentSpans.find(span => getSpanOp(span) === HTTP_SERVER);
  const rpcSpan = segmentSpans.find(span => getSpanOp(span) === RPC);

  expect(rpcSpan?.name).toBe('echo');
  expect(rpcSpan?.parent_span_id).toBe(workerSpan?.span_id);
});
