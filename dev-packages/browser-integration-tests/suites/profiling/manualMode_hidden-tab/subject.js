import * as Sentry from '@sentry/browser';
import { browserProfilingIntegration } from '@sentry/browser';

window.Sentry = Sentry;

window.profilerInstanceCount = 0;
window.Profiler = class extends window.Profiler {
  constructor(options) {
    super(options);
    window.profilerInstanceCount++;
  }
};

Sentry.init({
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  integrations: [browserProfilingIntegration()],
  tracesSampleRate: 1,
  profileSessionSampleRate: 1,
  profileLifecycle: 'manual',
});

function fibonacci(n) {
  return n <= 1 ? n : fibonacci(n - 1) + fibonacci(n - 2);
}

// Long enough to cross the 10ms sampling interval several times
window.doWork = () => fibonacci(38);
