async function run() {
  Sentry.captureException(new Error('first'));
  Sentry.captureException(new Error('second'));
  await Sentry.flush();
  window._testDone = true;
}

run();
