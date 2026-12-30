import { describe, expect, it } from 'vitest';
import { merge } from '../../../src/utils/merge';

describe('merge', () => {
  it('works with empty objects', () => {
    const oldData = {};
    const newData = {};

    const actual = merge(oldData, newData);

    expect(actual).toEqual({});
    expect(actual).toBe(oldData);
    expect(actual).not.toBe(newData);
  });

  it('works with empty merge object', () => {
    const oldData = { aa: 'aha' };
    const newData = {};

    const actual = merge(oldData, newData);

    expect(actual).toEqual({ aa: 'aha' });
    expect(actual).toBe(oldData);
    expect(actual).not.toBe(newData);
  });

  it('works with arbitrary data', () => {
    const oldData = {
      old1: 'old1',
      old2: 'old2',
      obj: { key: 'value1', key1: 'value1', deep: { key: 'value' } },
    } as any;
    const newData = {
      new1: 'new1',
      old2: 'new2',
      obj: { key2: 'value2', key: 'value2', deep: { key2: 'value2' } },
    } as any;

    const actual = merge(oldData, newData);

    expect(actual).toEqual({
      old1: 'old1',
      old2: 'new2',
      new1: 'new1',
      obj: {
        key2: 'value2',
        key: 'value2',
        key1: 'value1',
        deep: { key2: 'value2' },
      },
    });
    expect(actual).not.toBe(oldData);
    expect(actual).not.toBe(newData);
  });

  it.each([
    [undefined, { a: 'aa' }, { a: 'aa' }],
    [{ a: 'aa' }, undefined, undefined],
    [{ a: 'aa' }, null, null],
    [{ a: 'aa' }, { a: undefined }, { a: undefined }],
    [{ a: 'aa' }, { a: null }, { a: null }],
    [{ a: 'aa' }, { a: '' }, { a: '' }],
    [
      { a0: { a1: { a2: { a3: { a4: 'a4a' }, a3a: 'a3a' }, a2a: 'a2a' }, a1a: 'a1a' }, a0a: 'a0a' },
      { a0: { a1: { a2: { a3: { a4: 'a4b' }, a3b: 'a3b' }, a2b: 'a2b' }, a1b: 'a1b' }, a0b: 'a0b' },
      {
        a0: { a1: { a2: { a3: { a4: 'a4b' }, a3b: 'a3b' }, a2b: 'a2b' }, a1b: 'a1b', a1a: 'a1a' },
        a0b: 'a0b',
        a0a: 'a0a',
      },
    ],
  ])('works with %j and %j', (oldData, newData, expected) => {
    const actual = merge(oldData, newData as any);
    expect(actual).toEqual(expected);
  });
});

describe('merge with 1 level', () => {
  it.each([
    [{}, {}, {}],
    [{ a: 'aa' }, {}, { a: 'aa' }],
    [{ a: 'aa' }, { b: 'bb' }, { a: 'aa', b: 'bb' }],
    // overwrites existing keys
    [{ a: 'aa' }, { b: 'bb', a: 'cc' }, { a: 'cc', b: 'bb' }],
    // undefined values overwrite existing values
    [{ a: 'defined' }, { a: undefined, b: 'defined' }, { a: undefined, b: 'defined' }],
    [{ a: 'defined' }, { a: null, b: 'defined' }, { a: null, b: 'defined' }],
  ])('works with %s and %s', (oldData, newData, expected) => {
    expect(merge<Record<string, unknown>>(oldData, newData, 1)).toEqual(expected);
  });

  it('does not deep merge', () => {
    const oldData = { app: { app_version: 'v1' }, culture: { display_name: 'name1' } };
    const newData = { os: { name: 'os1' }, app: { app_name: 'name1' } };

    expect(merge<Record<string, unknown>>(oldData, newData, 1)).toEqual({
      os: { name: 'os1' },
      culture: { display_name: 'name1' },
      app: { app_name: 'name1' },
    });
  });

  it('returns the original object if no changes are made', () => {
    const tags = { a: 'aa' };
    expect(merge(tags, {} as typeof tags, 1)).toBe(tags);
  });
});
