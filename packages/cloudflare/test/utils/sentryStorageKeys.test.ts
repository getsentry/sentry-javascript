import { describe, expect, it, vi } from 'vitest';
import { instrumentDurableObjectStorage } from '../../src/instrumentations/instrumentDurableObjectStorage';

const SENTRY_KEYS = ['__SENTRY_AGENT_CONVERSATION_ID__', '__SENTRY_TRACE_LINK__alarm'];

type ListOptions = { prefix?: string; limit?: number; reverse?: boolean };

/** Follows the parts of the runtime's `list` contract that matter here: order, prefix and limit. */
function createStorage(userKeys: string[]) {
  const list = vi.fn(({ prefix = '', limit, reverse }: ListOptions = {}): [string, number][] => {
    if (limit !== undefined && (Number(limit) < 1 || Number(limit) > 2 ** 31 - 1)) {
      throw new TypeError('Invalid limit');
    }

    const keys = [...userKeys, ...SENTRY_KEYS].filter(key => key.startsWith(prefix)).sort();

    return (reverse ? keys.reverse() : keys).slice(0, limit).map(key => [key, 1]);
  });
  const asyncApi = { list: async (options?: ListOptions) => new Map(list(options)) };

  const storage = instrumentDurableObjectStorage({
    ...asyncApi,
    transaction: async (closure: (txn: unknown) => unknown) => closure(asyncApi),
    kv: { get: vi.fn(), put: vi.fn(), list: (options?: ListOptions) => list(options).values() },
  } as any);

  return { storage, list };
}

type Storage = ReturnType<typeof createStorage>['storage'];

describe.each([
  ['list', async (storage: Storage, options?: ListOptions) => [...(await storage.list(options)).keys()]],
  [
    'transaction list',
    async (storage: Storage, options?: ListOptions) =>
      storage.transaction(async txn => [...(await txn.list(options)).keys()]),
  ],
  ['kv.list', async (storage: Storage, options?: ListOptions) => [...storage.kv.list(options)].map(([key]) => key)],
])('%s', (_name, listKeys) => {
  // Uppercase letters sort before `_` and lowercase letters after it, so the SDK entries are in the middle.
  const userKeys = ['A', 'B', 'a', 'b'];

  it('leaves out the entries of the SDK', async () => {
    const { storage } = createStorage(userKeys);

    expect(await listKeys(storage)).toEqual(['A', 'B', 'a', 'b']);
    expect(await listKeys(storage, { prefix: '__SENTRY' })).toEqual([]);
  });

  it.each([1, 2, 3, 4, 5])('returns as many user entries as a limit of %i allows', async limit => {
    const { storage } = createStorage(userKeys);

    expect(await listKeys(storage, { limit })).toEqual(['A', 'B', 'a', 'b'].slice(0, limit));
    expect(await listKeys(storage, { limit, reverse: true })).toEqual(['b', 'a', 'B', 'A'].slice(0, limit));
  });

  it('keeps the limit when the prefix excludes the entries of the SDK', async () => {
    const { storage, list } = createStorage(userKeys);

    expect(await listKeys(storage, { prefix: 'a', limit: 1 })).toEqual(['a']);
    expect(list).toHaveBeenCalledWith({ prefix: 'a', limit: 1 });
  });

  it('accepts the highest limit the runtime allows', async () => {
    const { storage } = createStorage(userKeys);

    expect(await listKeys(storage, { limit: 2 ** 31 - 1 })).toEqual(userKeys);
  });

  it('accepts a numeric string as the limit', async () => {
    const { storage } = createStorage(userKeys);

    expect(await listKeys(storage, { limit: '3' as unknown as number })).toEqual(['A', 'B', 'a']);
  });

  it.each([0, -1, null as unknown as number, 2 ** 31])('lets the runtime reject a limit of %s', async limit => {
    const { storage } = createStorage(userKeys);

    await expect(listKeys(storage, { limit })).rejects.toThrow('Invalid limit');
  });
});

it('throws for invalid kv.list options before the iteration starts', () => {
  const { storage } = createStorage([]);

  expect(() => storage.kv.list({ limit: 0 })).toThrow('Invalid limit');
});

it('can resume a kv.list iteration after a break', () => {
  const { storage } = createStorage(['A', 'b', 'c']);
  const iterator = storage.kv.list();

  const [first] = iterator;

  expect(first).toEqual(['A', 1]);
  expect([...iterator]).toEqual([
    ['b', 1],
    ['c', 1],
  ]);
});

it('reads a limited kv.list to its end, so the runtime closes the statement behind it', () => {
  const { storage, list } = createStorage(['A', 'b', 'c']);
  const native = [...list({ limit: 3 })].values();
  list.mockReturnValueOnce({ values: () => native } as any);

  expect([...storage.kv.list({ limit: 1 })]).toEqual([['A', 1]]);
  expect(native.next().done).toBe(true);
});
