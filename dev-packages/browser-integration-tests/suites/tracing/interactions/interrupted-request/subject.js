document.querySelector('[data-test-id=add-to-cart]').addEventListener('click', () => {
  Sentry.startSpan({ name: 'Validate cart', op: 'function' }, () => {});

  setTimeout(() => {
    fetch('http://sentry-test-site.example/api/cart', { method: 'POST' });
  }, 100);
});
