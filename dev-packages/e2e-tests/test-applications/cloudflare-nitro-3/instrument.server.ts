export default (env: { E2E_TEST_DSN: string }) => ({
  dsn: env.E2E_TEST_DSN,
  environment: 'qa', // dynamic sampling bias to keep transactions
  tunnel: 'http://localhost:3031/', // proxy server
  tracesSampleRate: 1,
});
