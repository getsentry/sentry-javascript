import { createServer } from 'node:net';
import * as Sentry from '@sentry/node';
import Redis from 'ioredis';

// Never has a script in its cache, so each `evalsha` fails.
const server = createServer(socket => {
  socket.on('data', chunk => {
    for (const command of chunk
      .toString()
      .split(/^\*\d+\r\n/m)
      .slice(1)) {
      const [, name] = command.split('\r\n');
      socket.write(name === 'evalsha' ? '-NOSCRIPT No matching script\r\n' : '+OK\r\n');
    }
  });
});

server.listen(0, async () => {
  const redis = new Redis({ port: server.address().port, enableReadyCheck: false });
  redis.defineCommand('customCommand', { numberOfKeys: 1, lua: 'return 1' });

  await Sentry.startSpan({ name: 'Test Span' }, async () => {
    // ioredis sends the whole script the first time.
    await redis.customCommand('first-key');
    // ioredis sends only the hash, and sends the whole script again after the error.
    await redis.customCommand('second-key');
    // ioredis does not recover from this error.
    await redis.evalsha('unknown-hash', 1, 'direct-key').catch(() => {});
  });

  redis.disconnect();
  server.close();
});
