# Next.js initial client size

This App Router fixture measures initial client JavaScript from a production Turbopack build using the public `@sentry/nextjs` import and `withSentryConfig`:

- Errors only: `Sentry.init({ dsn })` without a sampler or build-time tracing exclusion. Next.js includes browser tracing by default, so this exposes its bundle cost.
- Tracing: `browserTracingIntegration()` and `tracesSampleRate: 1`.
- Tracing excluded at build time: init-only with `bundleSizeOptimizations.excludeTracing: true`.

The measurement sums unique JavaScript files in `.next/build-manifest.json`'s `rootMainFiles`, including Next.js and React. Each file is gzipped separately at level 9. Route-specific chunks, CSS, source maps, and files outside `rootMainFiles` are excluded. Gzip increases use the existing 500-byte limit once develop has a baseline; raw size is diagnostic.

The framework dependency graph is locked. The runner installs packed SDK packages in a temporary directory, resolving additional SDK dependencies from the registry. Missing local SDK dependency tarballs fail the measurement.

After building the SDK, run:

```sh
pnpm --filter @sentry/nextjs... -r --if-present run build:tarball
node dev-packages/size-limit-gh-action/measure-nextjs-size.mjs
```

Use `--published 11.27.0 --output /tmp/nextjs-11.27.json` to compare a published SDK version with the same framework dependencies.
