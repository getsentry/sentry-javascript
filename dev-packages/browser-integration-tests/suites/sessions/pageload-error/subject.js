document.getElementById('set-user').addEventListener('click', () => {
  Sentry.setUser({ id: '1337' });
});

document.getElementById('navigate').addEventListener('click', () => {
  history.pushState({}, '', '/next-page');
});

throw new Error('pageload error');
