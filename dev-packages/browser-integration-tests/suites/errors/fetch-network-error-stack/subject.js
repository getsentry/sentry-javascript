window.fetchAndCapture = async () => {
  try {
    await fetch('http://sentry-test-external.io/does-not-exist');
  } catch (error) {
    window.fetchErrorHasStack = error.stack !== undefined;
    Sentry.captureException(error);
  }
};
