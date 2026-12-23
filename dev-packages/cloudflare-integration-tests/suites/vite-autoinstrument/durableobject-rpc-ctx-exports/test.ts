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

it('propagates the trace over an RPC call that a Durable Object makes through ctx.exports', async ({ signal }) => {
  const runner = createRunner(__dirname).start(signal);

  const spansPromise = runner.collectStreamedSpans(
    spansOfTrace => spansOfTrace.filter(span => span.is_segment).length === 3,
  );

  const response = await runner.makeRequest<{ count: number; argumentCount: number }>('get', '/visit');
  expect(response).toEqual({ count: 1, argumentCount: 1 });

  const rpcSpans = (await spansPromise).filter(span => span.is_segment && getSpanOp(span) === 'rpc');
  const sessionSpan = rpcSpans.find(span => span.name === 'recordVisit');
  const counterSpan = rpcSpans.find(span => span.name === 'increment');

  expect(sessionSpan).toBeDefined();
  expect(counterSpan?.parent_span_id).toBe(sessionSpan?.span_id);
});

it('passes a Durable Object stub of ctx.exports as an RPC argument', async ({ signal }) => {
  const runner = createRunner(__dirname).start(signal);

  const response = await runner.makeRequest<{ count: number; argumentCount: number }>('get', '/visit-on-counter');

  expect(response).toEqual({ count: 1, argumentCount: 1 });
});

it('reads a property of a Durable Object over RPC through ctx.exports', async ({ signal }) => {
  const runner = createRunner(__dirname).start(signal);

  const response = await runner.makeRequest<{ limit: number }>('get', '/limit');

  expect(response).toEqual({ limit: 100 });
});
