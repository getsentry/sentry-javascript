import { defineHandler } from 'void';

// SOURCEMAP_MARKER_WORKER
export const GET = defineHandler(() => {
  throw new Error('Void route error');
});
