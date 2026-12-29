import * as Sentry from '@sentry/node';
import { once } from 'node:events';
import http from 'node:http';
import { setImmediate } from 'node:timers/promises';

async function run() {
  const server = http.createServer((req, res) => res.end(`${req.socket.remotePort}`));
  await once(server.listen(0), 'listening');

  for (const name of ['first', 'second']) {
    await Sentry.withIsolationScope(isolationScope => {
      isolationScope.setTag('caller', name);
      return Sentry.startSpan({ name }, async span => {
        const response = await fetch(`http://localhost:${server.address().port}/${name}`);
        span.setAttribute('api_connection', await response.text());
        span.setAttribute('caller.hook_path', Sentry.getCurrentScope().getScopeData().tags.hook_path);
      });
    });
    // Lets undici release the connection, so that the next request reuses it.
    await setImmediate();
  }

  await Sentry.flush();
  process.exit();
}

run();
