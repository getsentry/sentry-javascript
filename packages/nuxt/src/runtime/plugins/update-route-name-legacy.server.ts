import type { NitroAppPlugin } from 'nitropack';
import { trackRootSpanRequest, updateRouteBeforeResponse } from '../hooks/updateRouteBeforeResponse';

export default (nitroApp => {
  nitroApp.hooks.hook('request', trackRootSpanRequest);
  nitroApp.hooks.hook('beforeResponse', updateRouteBeforeResponse);
}) satisfies NitroAppPlugin;
