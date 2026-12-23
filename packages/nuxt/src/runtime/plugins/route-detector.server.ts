import { setHttpServerSpanRouteAttribute } from '@sentry/server-utils';
import { defineNuxtPlugin, useRouter } from 'nuxt/app';
import { isInternalRequest } from '../hooks/updateRouteBeforeResponse';

// In the plugin setup and not in the `app:rendered` hook: with `experimental.ssrStreaming`, Nuxt does not call that
// hook for a page that fails or redirects.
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

  // Not `currentRoute`: a route middleware can redirect the router to another page.
  const { matched } = useRouter().resolve(ssrContext.url);
  const route = matched[matched.length - 1]?.path;

  if (route) {
    setHttpServerSpanRouteAttribute(route);
  }
});
