import * as SentryNode from '@sentry/node';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { httpIntegration as svelteKitHttpIntegration } from '../../../src/server/integrations/http';

describe('httpIntegration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calls the original httpIntegration with incoming request span recording disabled', () => {
    const sentryNodeHttpIntegration = vi.spyOn(SentryNode, 'httpIntegration');
    svelteKitHttpIntegration({ breadcrumbs: false });

    expect(sentryNodeHttpIntegration).toHaveBeenCalledTimes(1);
    expect(sentryNodeHttpIntegration).toHaveBeenCalledWith({
      breadcrumbs: false, // leaves other options untouched
      disableIncomingRequestSpans: true,
    });
  });

  it('records the options the user passed, not the span recording it turns off', () => {
    const integration = svelteKitHttpIntegration({ breadcrumbs: false });

    expect(integration._options).toEqual({ breadcrumbs: false });
  });

  it('allows users to override incoming request span recording', () => {
    const sentryNodeHttpIntegration = vi.spyOn(SentryNode, 'httpIntegration');
    svelteKitHttpIntegration({ breadcrumbs: false, disableIncomingRequestSpans: false });

    expect(sentryNodeHttpIntegration).toHaveBeenCalledTimes(1);
    expect(sentryNodeHttpIntegration).toHaveBeenCalledWith({
      breadcrumbs: false,
      disableIncomingRequestSpans: false,
    });
  });
});
