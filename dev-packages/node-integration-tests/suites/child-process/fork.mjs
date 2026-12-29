import * as Sentry from '@sentry/node';
import { loggingTransport } from '@sentry-internal/node-integration-tests';
import { fork } from 'child_process';
import * as path from 'path';

const __dirname = new URL('.', import.meta.url).pathname;

Sentry.init({
  debug: true,
  dsn: 'https://public@dsn.ingest.sentry.io/1337',
  release: '1.0',
  transport: loggingTransport,
});

fork(path.join(__dirname, 'child.mjs')).on('exit', () => {
  // Wait until all `exit` listeners ran, so that the SDK has added its breadcrumb.
  setImmediate(() => {
    throw new Error('Exiting main process');
  });
});
