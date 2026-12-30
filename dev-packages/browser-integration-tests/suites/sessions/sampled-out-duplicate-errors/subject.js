const originalRandom = Math.random;

// Captures one error for each `[message, sampleRoll]` pair. All errors come from the same line, so errors with the
// same message have the same stack trace. The SDK samples an error out when `Math.random()` is above `sampleRate`.
window.captureErrors = errors => {
  for (const [message, sampleRoll] of errors) {
    Math.random = () => sampleRoll;
    try {
      Sentry.captureException(new Error(message));
    } finally {
      Math.random = originalRandom;
    }
  }
};
