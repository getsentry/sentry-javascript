import { defineNuxtPlugin } from '#imports';

export default defineNuxtPlugin(nuxtApp => {
  if (nuxtApp.ssrContext?.url === '/test-param/plugin-error') {
    throw new Error('Plugin error');
  }
});
