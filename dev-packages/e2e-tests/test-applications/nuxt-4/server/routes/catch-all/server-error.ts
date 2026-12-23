import { defineEventHandler } from '#imports';

// The catch-all page `/catch-all/[...path]` matches the URL of this route too.
export default defineEventHandler(() => {
  throw new Error('Nuxt 4 Server route error below a catch-all page');
});
