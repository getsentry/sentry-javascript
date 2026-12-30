import { createServer } from 'node:net';
import * as Sentry from '@sentry/node';
import { startExpressServerAndSendPortToRunner } from '@sentry-internal/node-integration-tests';
import express from 'express';
import Redis from 'ioredis';

// Replies to `incr` with an error and to every other command with OK, so that no real redis is needed.
const server = createServer(socket => {
  socket.on('data', chunk => {
    for (const command of chunk
      .toString()
      .split(/^\*\d+\r\n/m)
      .slice(1)) {
      const [, name, , key] = command.split('\r\n');
      socket.write(name === 'incr' ? `-ERR cannot increment ${key}\r\n` : '+OK\r\n');
    }
  });
});

server.listen(0, () => {
  const redis = new Redis({ port: server.address().port, lazyConnect: true, enableReadyCheck: false });
  const app = express();

  app.use((req, _res, next) => {
    Sentry.setUser({ id: req.get('x-user-id') });
    next();
  });

  app.get('/profile', async (_req, res) => {
    res.send(await redis.get('profile'));
  });

  app.post('/visits', (_req, res) => {
    // Nobody handles this error.
    redis.incr('visits');
    res.send('ok');
  });

  startExpressServerAndSendPortToRunner(app);
});
