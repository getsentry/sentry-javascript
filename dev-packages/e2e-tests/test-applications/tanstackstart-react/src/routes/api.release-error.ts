import { createFileRoute } from '@tanstack/react-router';

// Only the release test throws this error. Dedupe drops an error that equals the previous one, so a test that threw
// `/api/error` at the same time in another worker would lose its event.
export const Route = createFileRoute('/api/release-error')({
  server: {
    handlers: {
      GET: async () => {
        throw new Error('Sentry Release Test Error');
      },
    },
  },
});
