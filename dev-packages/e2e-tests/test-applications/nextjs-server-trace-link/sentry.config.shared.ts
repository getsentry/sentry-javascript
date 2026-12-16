// Throwaway test project (org `sentry-junior`, project `nextjs-trace-links`), used when no DSN env var is set.
const FALLBACK_DSN = 'https://df0a2038708c057fd9ca573d7a0941c3@o4511496225685504.ingest.us.sentry.io/4512610996912128';

// `process.env.NEXT_PUBLIC_*` must be referenced literally so Next.js inlines it into the client bundle.
export const CLIENT_DSN = process.env.NEXT_PUBLIC_SENTRY_DSN || FALLBACK_DSN;
export const SERVER_DSN = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN || FALLBACK_DSN;
