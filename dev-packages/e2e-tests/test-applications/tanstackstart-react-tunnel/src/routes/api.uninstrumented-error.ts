import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/uninstrumented-error')({
  server: {
    handlers: {
      GET: () => {
        throw new Error('Auto-instrumentation test error');
      },
    },
  },
});
