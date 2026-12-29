import type { KVNamespace } from '@cloudflare/workers-types';
import { describe, expect, test, vi } from 'vitest';
import { instrumentKV } from '../../../src/instrumentations/worker/instrumentKV';

function createMockKVNamespace(): KVNamespace {
  return {
    get: vi.fn().mockResolvedValue('value'),
    getWithMetadata: vi.fn().mockResolvedValue({ value: 'value', metadata: null }),
    put: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue({ keys: [], list_complete: true }),
  } as unknown as KVNamespace;
}

describe('instrumentKV', () => {
  test('forwards get with the type argument', async () => {
    const kv = createMockKVNamespace();
    const wrapped = instrumentKV(kv, 'MY_KV');

    const result = await wrapped.get('test-key', 'json');

    expect(result).toBe('value');
    expect(kv.get).toHaveBeenCalledWith('test-key', 'json');
  });

  test('forwards unknown property accesses transparently', () => {
    const kv = Object.assign(createMockKVNamespace(), {
      customMethod: vi.fn().mockReturnValue('ok'),
    }) as KVNamespace & { customMethod: () => string };

    const wrapped = instrumentKV(kv, 'MY_KV');
    expect(wrapped.customMethod()).toBe('ok');
  });
});
