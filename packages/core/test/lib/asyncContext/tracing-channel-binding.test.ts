import { afterEach, describe, expect, it } from 'vitest';
import { getAsyncContextStrategy, setAsyncContextStrategy } from '../../../src/asyncContext';
import { hasTracingChannelBinding } from '../../../src/asyncContext/tracing-channel-binding';
import type { TracingChannelBinding } from '../../../src/asyncContext/types';
import { getMainCarrier } from '../../../src/carrier';

function setBindingProvider(provider: (() => TracingChannelBinding | undefined) | undefined): void {
  setAsyncContextStrategy({
    ...getAsyncContextStrategy(getMainCarrier()),
    getTracingChannelBinding: provider,
  });
}

describe('hasTracingChannelBinding', () => {
  afterEach(() => {
    setAsyncContextStrategy(undefined);
  });

  it('returns true when the strategy exposes a binding', () => {
    setBindingProvider(() => ({ asyncLocalStorage: {} }));

    expect(hasTracingChannelBinding()).toBe(true);
  });

  it('returns false when the strategy returns no binding', () => {
    setBindingProvider(() => undefined);

    expect(hasTracingChannelBinding()).toBe(false);
  });

  it('returns false when the strategy exposes no `getTracingChannelBinding`', () => {
    setAsyncContextStrategy(undefined);

    expect(hasTracingChannelBinding()).toBe(false);
  });
});
