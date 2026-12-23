import * as Sentry from '@sentry/cloudflare';

export default {
  async fetch(_request, _env, _ctx) {
    Sentry.captureMessage('POST with disabled body capture');
    return new Response('ok');
  },
} satisfies ExportedHandler;
