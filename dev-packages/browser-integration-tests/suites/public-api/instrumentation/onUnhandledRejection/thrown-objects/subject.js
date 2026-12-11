function run() {
  const reason = { a: 'b', b: 'c', c: 'd' };
  const promise = Promise.reject(reason);
  const event = new PromiseRejectionEvent('unhandledrejection', { promise, reason });
  // simulate an unhandled rejection without generating a Script error
  window.dispatchEvent(event);
}

run();
