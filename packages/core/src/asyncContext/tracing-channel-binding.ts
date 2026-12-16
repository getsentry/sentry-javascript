import { getMainCarrier } from '../carrier';
import { safeUnref } from '../utils/timer';
import { getAsyncContextStrategy } from './index';

/**
 * Whether the active async context strategy exposes a tracing channel binding.
 */
export function hasTracingChannelBinding(): boolean {
  return !!getAsyncContextStrategy(getMainCarrier()).getTracingChannelBinding?.();
}

/**
 * Execute a callback whenever the tracing channel binding is available.
 * If it is not available after retry, the callback is not executed.
 *
 * @deprecated Use `hasTracingChannelBinding()` instead. The binding is set up before integrations run,
 * so it no longer needs to be waited for.
 */
// TODO(v12): Remove this.
export function waitForTracingChannelBinding(callback: () => void, retries = 1): void {
  if (hasTracingChannelBinding()) {
    callback();
    return;
  }

  if (!retries) {
    return;
  }

  safeUnref(
    setTimeout(() => {
      // oxlint-disable-next-line typescript/no-deprecated
      waitForTracingChannelBinding(callback, retries - 1);
    }, 1),
  );
}
