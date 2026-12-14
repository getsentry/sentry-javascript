import { afterEach, describe, expect, it, vi } from 'vitest';
import { isNitroDevServer } from '../src/devServer';
import { getDefaultIntegrations } from '../src/sdk';

const { httpIntegration, nitroIntegration } = vi.hoisted(() => ({
  httpIntegration: vi.fn(() => ({ name: 'Http' })),
  nitroIntegration: vi.fn(() => ({ name: 'Nitro' })),
}));

vi.mock('@sentry/node', async importOriginal => ({
  ...(await importOriginal<object>()),
  httpIntegration,
  nitroIntegration,
}));

describe('getDefaultIntegrations', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('sets up a single Http integration that skips the dev server requests', () => {
    const integrations = getDefaultIntegrations({});

    expect(integrations?.filter(integration => integration.name === 'Http')).toHaveLength(1);
    expect(httpIntegration).toHaveBeenCalledWith({ ignoreIncomingRequests: isNitroDevServer });
  });

  it('keeps the default Nitro integration', () => {
    const integrations = getDefaultIntegrations({});

    expect(integrations?.filter(integration => integration.name === 'Nitro')).toHaveLength(1);
    expect(nitroIntegration).not.toHaveBeenCalled();
  });

  it('sets up a Nitro integration that handles no errors with `enableNitroErrorHandler: false`', () => {
    const integrations = getDefaultIntegrations({ enableNitroErrorHandler: false });

    expect(integrations?.filter(integration => integration.name === 'Nitro')).toHaveLength(1);
    expect(nitroIntegration).toHaveBeenCalledWith({ shouldHandleError: false });
  });
});
