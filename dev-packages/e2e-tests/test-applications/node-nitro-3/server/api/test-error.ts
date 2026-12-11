import { defineHandler } from 'nitro/h3';

// SOURCEMAP_MARKER_SERVER: the uploaded source maps must carry this file's source.
export default defineHandler(() => {
  throw new Error('This is a test error');
});
