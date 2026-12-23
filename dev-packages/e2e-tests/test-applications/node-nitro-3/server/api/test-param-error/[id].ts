import { fetch } from 'nitro';
import { defineHandler } from 'nitro/h3';

export default defineHandler(async () => {
  // The internal request shares the isolation scope of this one.
  await fetch('/api/test-param/456');
  throw new Error('This is a test error of a route with a parameter');
});
