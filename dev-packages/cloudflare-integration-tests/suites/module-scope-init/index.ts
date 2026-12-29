import * as Sentry from '@sentry/cloudflare';
import { env } from 'cloudflare:workers';

const options = { dsn: (env as { SENTRY_DSN: string }).SENTRY_DSN };

// The Astro SDK also creates the client at module scope, so `HEAD` requests have a client.
Sentry._INTERNAL_init(options);

export default Sentry.withSentry(() => options, {
  async fetch() {
    Sentry.captureException(new Error('Error in HEAD request'));
    return new Response(null);
  },
});
