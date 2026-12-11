setTimeout(function thirdPartyTimeout() {
  throw new Error('third-party setTimeout error');
});

const image = new Image();
image.addEventListener('error', function thirdPartyAsyncListener() {
  throw new Error('third-party async listener error');
});
image.src = 'data:,not-an-image';

// An iframe without `src` fires `load` inside `appendChild`, so the wrapper is called by this script.
const iframe = document.createElement('iframe');
iframe.addEventListener('load', function thirdPartySyncListener() {
  throw new Error('third-party sync listener error');
});
document.body.appendChild(iframe);
