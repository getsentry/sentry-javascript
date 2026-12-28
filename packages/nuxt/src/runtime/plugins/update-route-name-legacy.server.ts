import type { NitroAppPlugin } from 'nitropack';
import { useRuntimeConfig } from 'nitropack/runtime';
import { trackRootSpanRequest, updateRouteBeforeResponse } from '../hooks/updateRouteBeforeResponse';

export default (nitroApp => {
  const routeRules = useRuntimeConfig().nitro?.routeRules;

  nitroApp.hooks.hook('request', trackRootSpanRequest);
  nitroApp.hooks.hook('beforeResponse', event => updateRouteBeforeResponse(event, routeRules));
  // Nitro sends the response of a failed request in its error handler, and then does not call `beforeResponse`.
  nitroApp.hooks.hook('error', (_error, { event }) => {
    if (event) {
      updateRouteBeforeResponse(event, routeRules);
    }
  });
}) satisfies NitroAppPlugin;
