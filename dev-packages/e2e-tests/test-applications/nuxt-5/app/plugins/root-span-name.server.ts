import { defineNuxtPlugin } from '#imports';
import * as Sentry from '@sentry/nuxt';

export default defineNuxtPlugin(nuxtApp => {
  const activeSpan = Sentry.getActiveSpan();

  if (activeSpan && nuxtApp.ssrContext?.url === '/test-param/custom-root-span-name') {
    Sentry.updateSpanName(Sentry.getRootSpan(activeSpan), 'custom root span name');
  }
});
