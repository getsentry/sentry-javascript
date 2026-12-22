import * as Sentry from '@sentry/cloudflare';

export default {
  async fetch(_request, _env, _ctx) {
    Sentry.metrics.count('test.counter', 1, { attributes: { endpoint: '/api/test' } });
    await Sentry.flush();
    return new Response('OK');
  },
} satisfies ExportedHandler;
