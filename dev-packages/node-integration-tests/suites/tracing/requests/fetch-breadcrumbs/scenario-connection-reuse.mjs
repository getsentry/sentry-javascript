import * as Sentry from '@sentry/node';
import { EventEmitter, once } from 'node:events';
import http from 'node:http';

async function listen(handler) {
  const server = http.createServer(handler);
  await once(server.listen(0), 'listening');
  return `http://localhost:${server.address().port}`;
}

async function run() {
  const apiUrl = await listen((req, res) => res.end(`${req.socket.remotePort}`));

  const progress = new EventEmitter();
  const firstCalledApi = once(progress, 'first-called-api');
  const secondIsDone = once(progress, 'second-is-done');

  const appUrl = await listen(async (req, res) => {
    const apiResponse = await fetch(`${apiUrl}/called-by${req.url}`);
    Sentry.setTag('api_connection', await apiResponse.text());
    if (req.url === '/first') {
      progress.emit('first-called-api');
      await secondIsDone;
    }
    Sentry.captureException(new Error(req.url));
    res.end();
  });

  const first = fetch(`${appUrl}/first`);
  await firstCalledApi;
  await fetch(`${appUrl}/second`);
  // Keeps the events in a fixed order.
  await Sentry.flush();
  progress.emit('second-is-done');
  await first;

  await Sentry.flush();
  process.exit();
}

run();
