// Based on possible TypeError exceptions from https://developer.mozilla.org/en-US/docs/Web/API/Window/fetch

// Network error (e.g. ad-blocked, offline, page does not exist, ...)
window.networkError = () => {
  fetch('http://sentry-test-external.io/does-not-exist');
};

window.networkErrorSubdomain = () => {
  fetch('http://subdomain.sentry-test-external.io/does-not-exist');
};

window.networkErrorWithPort = () => {
  fetch('http://sentry-test-external.io:3000/does-not-exist');
};
