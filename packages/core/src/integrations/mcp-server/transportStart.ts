import type { MCPTransport } from './types';

/**
 * Runs `beforeStart` right before the transport's next `start()` call, then restores the original method.
 * The MCP SDK assigns `onmessage` and `onclose` in `connect()` before it starts the transport, so this is the last
 * point at which those handlers can be wrapped before the first message arrives.
 * Returns a function that restores `start` if it was never called.
 */
export function interceptTransportStart(transport: MCPTransport, beforeStart: () => void): () => void {
  let transportStart: MCPTransport['start'];
  let originalDescriptor: PropertyDescriptor | undefined;

  try {
    transportStart = transport.start;
    originalDescriptor = Object.getOwnPropertyDescriptor(transport, 'start');
  } catch {
    return () => undefined;
  }

  if (typeof transportStart !== 'function') {
    return () => undefined;
  }

  const originalStart = transportStart;
  let isInstalled = false;

  const restoreStart = (): void => {
    if (!isInstalled) {
      return;
    }

    try {
      const currentDescriptor = Object.getOwnPropertyDescriptor(transport, 'start');
      if (currentDescriptor?.value !== interceptedStart) {
        isInstalled = false;
        return;
      }

      if (originalDescriptor) {
        Object.defineProperty(transport, 'start', originalDescriptor);
        isInstalled = false;
      } else if (Reflect.deleteProperty(transport, 'start')) {
        isInstalled = false;
      }
    } catch {}
  };

  function interceptedStart(this: MCPTransport): Promise<void> {
    // Restoring first keeps recursive calls and user-observed method identity identical to the original transport.
    restoreStart();
    beforeStart();
    return originalStart.call(this);
  }

  const replacementDescriptor: PropertyDescriptor =
    originalDescriptor && 'value' in originalDescriptor
      ? { ...originalDescriptor, value: interceptedStart }
      : {
          configurable: originalDescriptor?.configurable ?? true,
          enumerable: originalDescriptor?.enumerable ?? false,
          writable: true,
          value: interceptedStart,
        };

  try {
    Object.defineProperty(transport, 'start', replacementDescriptor);
    isInstalled = true;
  } catch {
    // The post-connect fallback preserves the previous behavior for transports which cannot be patched.
  }

  return restoreStart;
}
