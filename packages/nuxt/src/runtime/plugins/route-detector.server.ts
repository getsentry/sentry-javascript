import { setHttpServerSpanRouteAttribute } from '@sentry/server-utils';
import { defineNuxtPlugin, useRouter } from 'nuxt/app';
import { isInternalRequest } from '../hooks/updateRouteBeforeResponse';

export default defineNuxtPlugin(nuxtApp => {
  const router = useRouter();

  nuxtApp.hook('app:rendered', ({ ssrContext }) => {
    // The error page of a failed API route and a server component also render with a page URL, but are no page request.
    if (!ssrContext || ssrContext.error || ssrContext.islandContext) {
      return;
    }

    // Another request renders this page in-process, for example an API route that calls `$fetch('/about')`.
    if (isInternalRequest(ssrContext.event)) {
      return;
    }

    // Not `currentRoute`, because after a redirect in a route middleware the router is at the target page.
    const { matched } = router.resolve(ssrContext.url);
    const route = matched[matched.length - 1]?.path;

    if (route) {
      setHttpServerSpanRouteAttribute(route);
    }
  });
});
