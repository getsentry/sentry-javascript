import { defineNitroPlugin } from 'nitropack/runtime';

// Makes an in-process request before the `request` hooks of later plugins see the outer request.
export default defineNitroPlugin(nitroApp => {
  nitroApp.hooks.hook('request', async event => {
    if (event.path === '/api/user/request-hook-fetch') {
      await $fetch('/api/test-param/from-request-hook');
    }
  });
});
