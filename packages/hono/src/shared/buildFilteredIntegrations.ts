import type { Integration, Options } from '@sentry/core';
import { getIntegrationsToSetup } from '@sentry/core';
import { filterHonoIntegration } from './filterHonoIntegration';

/**
 * Builds an `integrations` callback that removes the default Hono integration
 * to prevent double instrumentation.
 */
export function buildFilteredIntegrations(
  userIntegrations: Options['integrations'],
  filterUserIntegrations: boolean,
): (defaults: Integration[]) => Integration[] {
  if (Array.isArray(userIntegrations)) {
    const integrations = filterUserIntegrations
      ? userIntegrations.flat().filter(filterHonoIntegration)
      : userIntegrations;
    return (defaults: Integration[]) =>
      getIntegrationsToSetup({
        defaultIntegrations: defaults.filter(filterHonoIntegration),
        integrations,
      });
  }

  if (typeof userIntegrations === 'function') {
    return filterUserIntegrations
      ? (defaults: Integration[]) => [userIntegrations(defaults)].flat(2).filter(filterHonoIntegration)
      : // The function can also return a single integration.
        (defaults: Integration[]) => [userIntegrations(defaults.filter(filterHonoIntegration))].flat(2);
  }

  return (defaults: Integration[]) => defaults.filter(filterHonoIntegration);
}
