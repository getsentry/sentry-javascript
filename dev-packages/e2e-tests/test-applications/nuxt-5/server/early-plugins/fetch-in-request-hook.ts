import { definePlugin } from 'nitro';

// Makes an in-process request before the `request` hooks of later plugins see the outer request.
export default definePlugin(nitroApp => {
  nitroApp.hooks.hook('request', async event => {
    if (new URL(event.req.url).pathname === '/api/user/request-hook-fetch') {
      await $fetch('/api/test-param/from-request-hook');
    }
  });
});
