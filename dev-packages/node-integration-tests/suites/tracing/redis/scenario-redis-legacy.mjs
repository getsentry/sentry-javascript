import * as Sentry from '@sentry/node';
import redis from 'redis';

const client = redis.createClient({ host: 'localhost', port: 6380 });

function send(command, ...args) {
  return new Promise(resolve => client[command](...args, resolve));
}

client.once('ready', async () => {
  await Sentry.startSpan({ name: 'Test Span', op: 'test-span' }, async () => {
    await send('set', 'legacy-test-key', 'test-value');
    await send('get', 'legacy-test-key');
    // a failing command should produce a span with an error status
    await send('incr', 'legacy-test-key');
  });
  client.quit();
});
