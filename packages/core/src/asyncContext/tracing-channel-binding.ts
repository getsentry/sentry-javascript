import { getMainCarrier } from '../carrier';
import { getAsyncContextStrategy } from './index';

/**
 * Whether the active async context strategy exposes a tracing channel binding.
 */
export function hasTracingChannelBinding(): boolean {
  return !!getAsyncContextStrategy(getMainCarrier()).getTracingChannelBinding?.();
}
