document.querySelector('[data-test-id=load-button]').addEventListener('click', () => {
  Sentry.startInactiveSpan({ name: 'validate form' }).end();

  setTimeout(() => {
    fetch('http://sentry-test-site.example/api/data');
  }, 100);
});
