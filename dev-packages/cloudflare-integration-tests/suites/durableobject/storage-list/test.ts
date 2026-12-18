import { expect, it } from 'vitest';
import { createRunner } from '../../../runner';

const ASYNC_LISTS = {
  all: ['A', 'b', 'c'],
  limited: ['A', 'b'],
  limitedReverse: ['c', 'b', 'A'],
  inheritedOptions: ['b', 'c'],
  sentryPrefix: [],
  transaction: ['A', 'b'],
};

it('does not list the entries of the SDK in a SQLite-backed Durable Object', async ({ signal }) => {
  const runner = createRunner(__dirname).start(signal);

  expect(await runner.makeRequest('get', '/sqlite')).toEqual({
    storedTraceLink: true,
    ...ASYNC_LISTS,
    syncAll: ['A', 'b', 'c'],
    syncLimited: ['A', 'b'],
    syncLimitedReverse: ['c', 'b', 'A'],
    syncTransaction: ['A', 'b'],
    syncResumed: [['A'], ['b', 'c']],
    dropTableAfterLimitedList: 'dropped after 1 entry',
  });
});

it('does not list a trace link that an older SDK left in a KV-backed Durable Object', async ({ signal }) => {
  const runner = createRunner(__dirname).start(signal);

  expect(await runner.makeRequest('get', '/kv')).toEqual(ASYNC_LISTS);
});
