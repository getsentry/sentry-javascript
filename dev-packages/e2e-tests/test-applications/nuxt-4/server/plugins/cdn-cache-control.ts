import { defineNitroPlugin } from 'nitropack/runtime';

// Lets a CDN store the page only after `render:html`, like an app that sets its caching policy last.
export default defineNitroPlugin(nitroApp => {
  nitroApp.hooks.hook('render:response', (response, { event }) => {
    if (event.path === '/rendering-modes/cdn-cached-late-page') {
      response.headers = { ...response.headers, 'cdn-cache-control': 'max-age=60' };
    }
  });
});
