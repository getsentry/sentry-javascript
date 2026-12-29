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
  const options = { port: server.address().port, enableReadyCheck: false };
  const redis = new Redis(options);

  await Sentry.startSpan({ name: 'Test Span' }, async () => {
    // Not connected yet, so ioredis queues the command and sends it a second time later.
    await redis.incr('queued-key').catch(() => {});

    await new Promise(resolve => redis.incr('callback-key', resolve));

    await redis.pipeline().incr('pipeline-key').exec();

    // Fails because the client is already connected.
    await new Promise(resolve => redis.connect(resolve));

    redis.disconnect();
    await new Promise(resolve => redis.once('end', resolve));
    // Fails before the command is sent.
    await new Promise(resolve => redis.incr('closed-key', resolve));
  });

  const otherRedis = new Redis(options);
  await otherRedis.set('test-key', 'test-value');
  otherRedis.incr('unhandled-key');
  await new Promise(resolve => setTimeout(resolve, 100));

  otherRedis.disconnect();
  server.close();
});
