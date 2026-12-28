import * as Sentry from '@sentry/node';
import * as http from 'http';

const headers = { 'user-agent': 'curl/8.7.1' };

await Sentry.startSpan({ name: 'test_transaction' }, async () => {
  await new Promise((resolve, reject) => {
    http
      .get(`${process.env.SERVER_URL}/http`, { headers }, res => {
        res.resume();
        res.on('end', resolve);
      })
      .on('error', reject);
  });
  await fetch(`${process.env.SERVER_URL}/fetch`, { headers }).then(res => res.text());
});
