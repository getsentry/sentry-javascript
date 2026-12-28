import * as Sentry from '@sentry/node';

async function run() {
  await Sentry.startSpan({ name: 'GET /checkout' }, async () => {
    await fetch(`${process.env.SERVER_URL}/price`).then(res => res.text());
  });
  await Sentry.flush();
}

run();
