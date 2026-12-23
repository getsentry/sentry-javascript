import { getMainCarrier } from '../src/carrier';

export function resetGlobals(): void {
  getMainCarrier().__SENTRY__ = undefined;
}
