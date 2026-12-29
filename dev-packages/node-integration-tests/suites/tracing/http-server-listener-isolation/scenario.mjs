import * as Sentry from '@sentry/node';
import http from 'node:http';

function captureForUser(request) {
  const user = request.headers['x-user'];
  if (user) {
    Sentry.setUser({ id: user });
  }
  Sentry.captureException(new Error(`${request.url} ${user || 'anonymous'}`));
}

const server = http.createServer((request, response) => {
  Sentry.setTag('server_span_id', Sentry.getActiveSpan()?.spanContext().spanId);

  if (request.url === '/response-finish') {
    response.on('finish', () => captureForUser(request));
  }

  request.on('data', () => {});
  request.on('end', () => {
    if (request.url === '/request-end') {
      captureForUser(request);
    }
    response.end();
  });
});

function post(path, headers) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { port: server.address().port, path, method: 'POST', headers, agent: false },
      response => {
        response.resume();
        response.on('end', resolve);
      },
    );
    request.on('error', reject);
    request.end('body');
  });
}

server.listen(0, async () => {
  for (const path of ['/request-end', '/response-finish']) {
    for (const headers of [{ 'x-user': 'alice' }, {}]) {
      await post(path, headers);
      // Keeps the events in request order.
      await Sentry.flush();
    }
  }
  server.close();
});
