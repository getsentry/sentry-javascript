import type { NitroRuntimeConfigLike } from '@sentry/server-utils';
import type { NitroAppPlugin } from 'nitro/types';
import { trackRootSpanRequest, updateRouteBeforeResponse } from '../hooks/updateRouteBeforeResponse';
import type { H3Event } from 'nitro/h3';
import { useRuntimeConfig } from 'nitro/runtime-config';

export default (nitroApp => {
  const runtimeConfig = useRuntimeConfig() as NitroRuntimeConfigLike;

  nitroApp.hooks.hook('request', event => trackRootSpanRequest(event, runtimeConfig.app?.baseURL));
  // @ts-expect-error Hook in Nuxt 5 (Nitro 3) is called 'response' https://nitro.build/docs/plugins#available-hooks
  nitroApp.hooks.hook('response', (_response, event: H3Event) => updateRouteBeforeResponse(event, runtimeConfig));
}) satisfies NitroAppPlugin;
