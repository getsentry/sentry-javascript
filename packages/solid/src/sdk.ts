import type { BrowserOptions } from '@sentry/browser';
import { init as browserInit } from '@sentry/browser';
import type { Client } from '@sentry/core';
import { captureOptionsSetByUser, applySdkMetadata } from '@sentry/core';

/**
 * Initializes the Solid SDK
 */
export function init(options: BrowserOptions): Client | undefined {
  const opts = {
    ...captureOptionsSetByUser(options),
  };

  applySdkMetadata(opts, 'solid');

  return browserInit(opts);
}
