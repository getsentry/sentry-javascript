// The Sentry Vite plugin adds this to the client entry of a Void app.
window.__SENTRY_VOID__.matchPage = url => ({ pattern: url.includes('/users/') ? '/users/[id]' : '/', params: {} });
window.__SENTRY_VOID__.onPages();

document.getElementById('visit').addEventListener('click', async () => {
  await fetch('/users/42', { headers: { 'X-VoidPages': 'true' } });
  history.pushState({}, '', '/users/42');
});
