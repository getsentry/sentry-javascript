import { expect, it } from 'vitest';
import { createRunner } from '../../../runner';
import { getSpanOp } from '../../../spanUtils';

it('propagates the trace over an RPC call to a Durable Object reached through ctx.exports', async ({ signal }) => {
  const runner = createRunner(__dirname).start(signal);

  const spansPromise = runner.collectStreamedSpans(
    spansOfTrace => spansOfTrace.filter(span => span.is_segment).length === 2,
  );

  const response = await runner.makeRequest<{ count: number; argumentCount: number }>('get', '/increment');
  expect(response).toEqual({ count: 1, argumentCount: 1 });

  const segmentSpans = (await spansPromise).filter(span => span.is_segment);
  const workerSpan = segmentSpans.find(span => getSpanOp(span) === 'http.server');
  const durableObjectSpan = segmentSpans.find(span => getSpanOp(span) === 'rpc');

  expect(workerSpan).toBeDefined();
  expect(durableObjectSpan?.parent_span_id).toBe(workerSpan?.span_id);
});

it('propagates the trace over an RPC call to a named entrypoint reached through ctx.exports', async ({ signal }) => {
  const runner = createRunner(__dirname).start(signal);

  const spansPromise = runner.collectStreamedSpans(
    spansOfTrace => spansOfTrace.filter(span => span.is_segment).length === 2,
  );

  const response = await runner.makeRequest<{ greeting: string; argumentCount: number }>('get', '/greet');
  expect(response).toEqual({ greeting: 'hello docs', argumentCount: 1 });

  const segmentSpans = (await spansPromise).filter(span => span.is_segment);
  const workerSpan = segmentSpans.find(span => getSpanOp(span) === 'http.server');
  const entrypointSpan = segmentSpans.find(span => getSpanOp(span) === 'rpc');

  expect(workerSpan).toBeDefined();
  expect(entrypointSpan?.name).toBe('greet');
  expect(entrypointSpan?.parent_span_id).toBe(workerSpan?.span_id);
});
