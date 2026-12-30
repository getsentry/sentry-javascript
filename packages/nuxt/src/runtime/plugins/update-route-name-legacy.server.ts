import type { NitroAppPlugin } from 'nitropack';
import { trackRootSpanRequest, updateRouteBeforeResponse } from '../hooks/updateRouteBeforeResponse';

export default (nitroApp => {
  nitroApp.hooks.hook('request', trackRootSpanRequest);
  nitroApp.hooks.hook('beforeResponse', updateRouteBeforeResponse);
  // Nitro sends the response of a failed request in its error handler, and then does not call `beforeResponse`.
  nitroApp.hooks.hook('error', (_error, { event }) => {
    if (event) {
      updateRouteBeforeResponse(event);
    }
  });
}) satisfies NitroAppPlugin;
