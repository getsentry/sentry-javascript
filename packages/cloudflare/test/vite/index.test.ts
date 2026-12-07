import { warnOnDeprecatedAutoInstrumentOption } from '@sentry/bundler-plugins/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sentryCloudflareVitePlugin } from '../../src/vite/index';

vi.mock('@sentry/bundler-plugins/core', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  warnOnDeprecatedAutoInstrumentOption: vi.fn(),
}));

const AUTO_INSTRUMENT_PLUGIN = 'sentry-cloudflare-auto-instrument';

function pluginNames(options?: Parameters<typeof sentryCloudflareVitePlugin>[0]): string[] {
  return sentryCloudflareVitePlugin(options).map(plugin => plugin.name);
}

describe('sentryCloudflareVitePlugin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('enables auto-instrumentation by default', () => {
    expect(pluginNames()).toContain(AUTO_INSTRUMENT_PLUGIN);
    expect(warnOnDeprecatedAutoInstrumentOption).not.toHaveBeenCalled();
  });

  it.each([[true], [{ worker: true }], [{}]])('adds the auto-instrument plugin for `autoInstrument: %j`', option => {
    expect(pluginNames({ autoInstrument: option })).toContain(AUTO_INSTRUMENT_PLUGIN);
  });

  it.each([[false], [{ worker: false }]])('omits the auto-instrument plugin for `autoInstrument: %j`', option => {
    expect(pluginNames({ autoInstrument: option })).not.toContain(AUTO_INSTRUMENT_PLUGIN);
    expect(warnOnDeprecatedAutoInstrumentOption).not.toHaveBeenCalled();
  });

  it('omits the auto-instrument plugin with the deprecated `autoInstrumentation: false`', () => {
    expect(pluginNames({ autoInstrumentation: false })).not.toContain(AUTO_INSTRUMENT_PLUGIN);
    expect(warnOnDeprecatedAutoInstrumentOption).toHaveBeenCalledWith('autoInstrumentation', 'autoInstrument.worker');
  });

  it('lets `autoInstrument` win over the deprecated option', () => {
    expect(pluginNames({ autoInstrument: { worker: true }, autoInstrumentation: false })).toContain(
      AUTO_INSTRUMENT_PLUGIN,
    );
    expect(pluginNames({ autoInstrument: false, autoInstrumentation: true })).not.toContain(AUTO_INSTRUMENT_PLUGIN);
  });

  it('returns an inert orchestrion plugin when build-time instrumentation is disabled', () => {
    expect(pluginNames({ buildTimeInstrumentation: false })).toContain('sentry-orchestrion-disabled');
  });
});
