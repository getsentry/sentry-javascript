import { setHttpServerSpanRouteAttribute } from '@sentry/server-utils';
import { defineNuxtPlugin, useRouter } from 'nuxt/app';
import { isInternalRequest } from '../hooks/updateRouteBeforeResponse';

export default defineNuxtPlugin(nuxtApp => {
  const { ssrContext } = nuxtApp;

  // No page request: Nuxt also creates the app for the error page of a failed API route and for a server component.
  if (!ssrContext || ssrContext.error || ssrContext.islandContext) {
    return;
  }

  // Another request renders this page in-process, for example an API route that calls `$fetch('/about')`.
  if (isInternalRequest(ssrContext.event)) {
    return;
  }

  const router = useRouter();

  const setRoute = (): void => {
    // Not `currentRoute`: a route middleware can redirect the router to another page.
    const { matched } = router.resolve(ssrContext.url);
    const route = matched[matched.length - 1]?.path;

    if (route) {
      setHttpServerSpanRouteAttribute(route);
    }
  };

  // Now, and not only in `app:created`: Nuxt does not call that hook when a plugin of the app throws.
  setRoute();
  // Again after the plugins of the app, because they can add routes. Not in `app:rendered`: with
  // `experimental.ssrStreaming`, Nuxt does not call that hook for a page that fails or redirects.
  nuxtApp.hook('app:created', setRoute);
});
