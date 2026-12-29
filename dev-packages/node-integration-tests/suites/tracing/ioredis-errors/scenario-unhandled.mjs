import { createServer } from 'node:net';
import * as Sentry from '@sentry/node';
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

server.listen(0, async () => {
  const redis = new Redis({ port: server.address().port, enableReadyCheck: false });

  await Sentry.startSpan({ name: 'Test Span' }, async () => {
    await redis.set('test-key', 'test-value');
    // Nobody handles this error.
    redis.incr('unhandled-key');
    await new Promise(resolve => setTimeout(resolve, 100));
  });

  redis.disconnect();
  server.close();
});
