import { createServer } from 'node:net';
import * as Sentry from '@sentry/node';
import Redis from 'ioredis';

// The port of the node that owns all slots.
let slotOwner;

function startNode(onGet) {
  const server = createServer(socket => {
    socket.on('data', chunk => {
      // One chunk can hold several commands.
      for (const command of chunk
        .toString()
        .split(/^\*\d+\r\n/m)
        .slice(1)) {
        const [, name, , key] = command.split('\r\n');
        if (name === 'cluster') {
          socket.write(`*1\r\n*3\r\n:0\r\n:16383\r\n*2\r\n$9\r\n127.0.0.1\r\n:${slotOwner}\r\n`);
        } else {
          socket.write(name === 'get' ? onGet(key) : '+OK\r\n');
        }
      }
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function run() {
  const secondNode = await startNode(() => '$5\r\nhello\r\n');
  const secondPort = secondNode.address().port;
  const firstNode = await startNode(key => {
    if (key !== 'moved-key') {
      return `-ERR cannot get ${key}\r\n`;
    }
    slotOwner = secondPort;
    return `-MOVED 1 127.0.0.1:${secondPort}\r\n`;
  });
  slotOwner = firstNode.address().port;

  const cluster = new Redis.Cluster([{ host: '127.0.0.1', port: firstNode.address().port }], {
    enableReadyCheck: false,
  });
  await new Promise(resolve => cluster.once('ready', resolve));

  await Sentry.startSpan({ name: 'Test Span' }, async () => {
    await new Promise(resolve => cluster.get('failed-key', resolve));
    // The first node redirects the command to the second node.
    await cluster.get('moved-key');
  });

  cluster.disconnect();
  firstNode.close();
  secondNode.close();
}

run();
