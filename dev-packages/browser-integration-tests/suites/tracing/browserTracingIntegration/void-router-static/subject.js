window.__SENTRY_VOID__ = { matchPage: url => ({ pattern: new URL(url, location.href).pathname, params: {} }) };

document.getElementById('visit').addEventListener('click', async () => {
  // Void uses one signal for all requests of a visit.
  const options = { headers: { 'X-VoidPages': 'true' }, signal: new AbortController().signal };
  await fetch('/moved', options);
  await fetch('/new', options);
  history.pushState({}, '', '/new');
});
