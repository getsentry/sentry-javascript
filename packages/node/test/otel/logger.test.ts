import { diag } from '@opentelemetry/api';
import { debug } from '@sentry/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupOpenTelemetryLogger } from '../../src/otel/logger';

describe('setupOpenTelemetryLogger', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.restoreAllMocks();
    errorSpy = vi.spyOn(debug, 'error').mockImplementation(() => undefined);
    warnSpy = vi.spyOn(debug, 'warn').mockImplementation(() => undefined);
    logSpy = vi.spyOn(debug, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    diag.disable();
  });

  it('forwards OpenTelemetry diag messages to the Sentry debug logger', () => {
    setupOpenTelemetryLogger();
    vi.clearAllMocks();

    diag.error('exporter failed', 503);
    diag.warn('span limit reached');
    diag.info('instrumentation enabled');
    diag.debug('patching module');

    expect(errorSpy.mock.calls).toEqual([['exporter failed', 503]]);
    expect(warnSpy.mock.calls).toEqual([['span limit reached']]);
    expect(logSpy.mock.calls).toEqual([['instrumentation enabled'], ['patching module']]);
  });

  it('drops verbose messages', () => {
    setupOpenTelemetryLogger();
    vi.clearAllMocks();

    diag.verbose('hook details');

    expect(logSpy).not.toHaveBeenCalled();
  });

  it('does not warn about replacing the logger when called again', () => {
    setupOpenTelemetryLogger();

    setupOpenTelemetryLogger();

    expect(warnSpy).not.toHaveBeenCalled();
  });
});
