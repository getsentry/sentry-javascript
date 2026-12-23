import * as Sentry from '@sentry/browser';

window.Sentry = Sentry;

// Requests are recorded instead of sent: Playwright doesn't report the ones a page starts while it unloads.
function recordRequest(_url, { body, headers }) {
  const requests = JSON.parse(sessionStorage.getItem('requests') || '[]');
  requests.push({
    gzip: new Headers(headers).get('Content-Encoding') === 'gzip',
    body: typeof body === 'string' ? body : btoa(String.fromCharCode(...body)),
  });
  sessionStorage.setItem('requests', JSON.stringify(requests));
  return Promise.resolve(new Response('{}'));
}

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  integrations: [Sentry.browserTracingIntegration({ idleTimeout: 60_000, finalTimeout: 60_000 })],
  tracesSampleRate: 1,
  transport: options => Sentry.makeFetchTransport({ ...options, compression: 'gzip' }, recordRequest),
});
