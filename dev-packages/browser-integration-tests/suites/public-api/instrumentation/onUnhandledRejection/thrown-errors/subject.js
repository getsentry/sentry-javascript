function run() {
  const reason = new Error('promiseError');
  const promise = Promise.reject(reason);
  const event = new PromiseRejectionEvent('unhandledrejection', { promise, reason });
  // simulate an unhandled rejection without generating a Script error
  window.dispatchEvent(event);
}

run();
