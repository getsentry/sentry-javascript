# Next.js initial client size

This minimal App Router app measures the JavaScript downloaded on a fresh page load after a production Turbopack build. It uses the public `@sentry/nextjs` import, `withSentryConfig`, and browser tracing with the v11 default span streaming lifecycle.

The measurement sums the unique JavaScript files in `.next/build-manifest.json`'s `rootMainFiles`, compressing each file separately at gzip level 9. It includes the Next.js and React runtime. Route-specific chunks, source maps, CSS, and polyfills outside `rootMainFiles` are excluded. Chunk filenames can change without changing which files are counted.

The fixture locks Next.js and React dependencies. The measurement copies it to a temporary directory, adds the SDK dependency and local tarball overrides, and updates the lockfile there. SDK transitive dependencies added during that install are resolved from the registry; the fixture lock does not pin the entire SDK dependency graph. Local SDK dependencies must have tarballs, so a missing pack cannot silently fall back to a published SDK.

From the repository root, after building the SDK:

```sh
pnpm --filter @sentry/nextjs... -r --if-present run build:tarball
node dev-packages/size-limit-gh-action/measure-nextjs-size.mjs
```

To compare published SDK versions using the same fixture:

```sh
node dev-packages/size-limit-gh-action/measure-nextjs-size.mjs --published 11.27.0 --output /tmp/nextjs-11.27.json
node dev-packages/size-limit-gh-action/measure-nextjs-size.mjs --published 11.28.0 --output /tmp/nextjs-11.28.json
```

CI adds raw and gzip rows to the existing size report and stores them in its baseline artifact. Once the first baseline is available on `develop`, gzip increases use the existing 500-byte limit. The introducing PR shows these rows as added because previous baseline artifacts have no Next.js/Turbopack measurement.
