import { setHttpServerSpanRouteAttribute } from '@sentry/server-utils';
import { defineNuxtPlugin, useRouter } from 'nuxt/app';
import { isInternalRequest } from '../hooks/updateRouteBeforeResponse';

export default defineNuxtPlugin(nuxtApp => {
  const router = useRouter();

  nuxtApp.hook('app:rendered', ({ ssrContext }) => {
    // No page request: Nuxt also renders here for the error page of a failed API route and for a server component.
    if (!ssrContext || ssrContext.error || ssrContext.islandContext) {
      return;
    }

    // Another request renders this page in-process, for example an API route that calls `$fetch('/about')`.
    if (isInternalRequest(ssrContext.event)) {
      return;
    }

    // Not `currentRoute`: after a redirect in a route middleware, the router is already at the target page.
    const { matched } = router.resolve(ssrContext.url);
    const route = matched[matched.length - 1]?.path;

    if (route) {
      setHttpServerSpanRouteAttribute(route);
    }
  });
});
