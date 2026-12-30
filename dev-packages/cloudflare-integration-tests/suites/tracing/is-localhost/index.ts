import * as Sentry from '@sentry/cloudflare';

export default {
  async fetch(_request, _env, _ctx) {
    Sentry.startSpan({ name: 'child-span' }, () => {
      // noop
    });
    return Response.json({ status: 'ok' });
  },
} satisfies ExportedHandler;
