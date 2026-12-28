import { describe, expectTypeOf, it } from 'vitest';
import type { DataCollection, ExhaustiveDataCollection } from '../../src';
import type { DeepRequired } from '../../src/types/datacollection';

const everyKey = {
  userInfo: false,
  cookies: { allow: ['theme'] },
  httpHeaders: { request: { deny: ['x-forwarded-for'] }, response: false },
  httpBodies: ['incomingRequest'],
  urlQueryParams: false,
  graphQL: { document: true, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  hostName: false,
  stackFrameVariables: { deny: ['password'] },
  frameContextLines: 5,
} satisfies DataCollection;

describe('ExhaustiveDataCollection', () => {
  it('accepts a config that sets every DataCollection key', () => {
    expectTypeOf(everyKey).toExtend<ExhaustiveDataCollection>();
  });

  it('is assignable to DataCollection', () => {
    expectTypeOf<ExhaustiveDataCollection>().toExtend<DataCollection>();
  });

  it('accepts every CollectBehavior form', () => {
    expectTypeOf({ ...everyKey, cookies: true }).toExtend<ExhaustiveDataCollection>();
    expectTypeOf({ ...everyKey, cookies: { allow: ['theme'] } }).toExtend<ExhaustiveDataCollection>();
    expectTypeOf({ ...everyKey, cookies: { deny: ['session'] } }).toExtend<ExhaustiveDataCollection>();
  });

  it('accepts the shorthand form of httpHeaders', () => {
    expectTypeOf({ ...everyKey, httpHeaders: false }).toExtend<ExhaustiveDataCollection>();
    expectTypeOf({ ...everyKey, httpHeaders: { allow: ['accept'] } }).toExtend<ExhaustiveDataCollection>();
  });

  it('accepts an empty httpBodies list', () => {
    expectTypeOf({ ...everyKey, httpBodies: [] }).toExtend<ExhaustiveDataCollection>();
  });

  it('rejects a config without a top-level key', () => {
    const { queues: _queues, ...withoutQueues } = everyKey;

    expectTypeOf(withoutQueues).not.toExtend<ExhaustiveDataCollection>();
  });

  it('rejects a nested object without one of its keys', () => {
    expectTypeOf({ ...everyKey, genAI: { inputs: false } }).not.toExtend<ExhaustiveDataCollection>();
  });

  it('rejects the per-direction httpHeaders form without a direction', () => {
    expectTypeOf({ ...everyKey, httpHeaders: { request: true } }).not.toExtend<ExhaustiveDataCollection>();
  });

  it('rejects undefined as a value', () => {
    expectTypeOf({ ...everyKey, queues: undefined }).not.toExtend<ExhaustiveDataCollection>();
  });
});

describe('DeepRequired', () => {
  it('keeps function types unchanged', () => {
    type Options = { shouldCollect?: (key: string) => boolean };

    expectTypeOf<DeepRequired<Options>>().toEqualTypeOf<{ shouldCollect: (key: string) => boolean }>();
  });
});
