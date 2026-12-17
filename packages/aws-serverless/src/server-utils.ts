// The esbuild plugin points the code that it injects into instrumented packages at this file. It is a separate
// entry, because that code can import any export, also those that the SDK itself does not use.
export * from '@sentry/server-utils';
