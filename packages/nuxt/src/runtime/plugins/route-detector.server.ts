import { setHttpServerSpanRouteAttribute } from '@sentry/server-utils';
import { defineNuxtPlugin, useRouter } from 'nuxt/app';

export default defineNuxtPlugin(nuxtApp => {
  const router = useRouter();

  nuxtApp.hook('app:rendered', ({ ssrContext }) => {
    // The error page of a failed API route and a server component also render with a page URL, but are no page request.
    if (!ssrContext || ssrContext.error || ssrContext.islandContext) {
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
