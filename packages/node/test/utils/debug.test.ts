import { beforeEach, describe, expect, it, vi } from 'vitest';

async function loadIsDebuggerEnabled(inspectorUrl: () => string | undefined) {
  vi.doMock('node:inspector', () => ({ url: inspectorUrl }));
  const { isDebuggerEnabled } = await import('../../src/utils/debug');
  return isDebuggerEnabled;
}

describe('isDebuggerEnabled', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doUnmock('node:inspector');
  });

  it('returns true when the inspector has a URL', async () => {
    const isDebuggerEnabled = await loadIsDebuggerEnabled(() => 'ws://127.0.0.1:9229/4f6c5f0e-3b0a-4d9e-9f3c');

    await expect(isDebuggerEnabled()).resolves.toBe(true);
  });

  it('returns false when the inspector has no URL', async () => {
    const isDebuggerEnabled = await loadIsDebuggerEnabled(() => undefined);

    await expect(isDebuggerEnabled()).resolves.toBe(false);
  });

  it('returns false when node:inspector cannot load', async () => {
    vi.doMock('node:inspector', () => {
      throw new Error('Inspector is not available');
    });
    const { isDebuggerEnabled } = await import('../../src/utils/debug');

    await expect(isDebuggerEnabled()).resolves.toBe(false);
  });

  it('keeps the result of the first call', async () => {
    const inspectorUrl = vi.fn<() => string | undefined>(() => undefined);
    const isDebuggerEnabled = await loadIsDebuggerEnabled(inspectorUrl);
    await isDebuggerEnabled();
    inspectorUrl.mockReturnValue('ws://127.0.0.1:9229/4f6c5f0e-3b0a-4d9e-9f3c');

    const result = await isDebuggerEnabled();

    expect(result).toBe(false);
    expect(inspectorUrl).toHaveBeenCalledTimes(1);
  });
});
