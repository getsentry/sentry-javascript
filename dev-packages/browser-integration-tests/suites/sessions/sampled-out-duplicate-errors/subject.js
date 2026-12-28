const originalRandom = Math.random;

// Captures one error for each sample roll. All errors come from the same line, so they have the same stack trace.
// The SDK samples an error out when `Math.random()` is above `sampleRate`.
window.captureDatabaseErrors = sampleRolls => {
  for (const sampleRoll of sampleRolls) {
    Math.random = () => sampleRoll;
    try {
      Sentry.captureException(new Error('database is down'));
    } finally {
      Math.random = originalRandom;
    }
  }
};
