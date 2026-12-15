<p align="center">
  <a href="https://sentry.io/?utm_source=github&utm_medium=logo" target="_blank">
    <picture>
      <source srcset="https://sentry-brand.storage.googleapis.com/sentry-logo-white.png" media="(prefers-color-scheme: dark)" />
      <source srcset="https://sentry-brand.storage.googleapis.com/sentry-wordmark-dark-280x84.png" media="(prefers-color-scheme: light), (prefers-color-scheme: no-preference)" />
      <img src="https://sentry-brand.storage.googleapis.com/sentry-wordmark-dark-280x84.png" alt="Sentry" width="280">
    </picture>
  </a>
</p>

# Official Sentry SDK for AWS Lambda

The official Sentry SDK for monitoring AWS Lambda Event Functions (formerly called Lambda functions).

For Lambda Web Functions, which run a standard HTTP server, use [`@sentry/node`](https://github.com/getsentry/sentry-javascript/tree/master/packages/node) instead. Its default
[`awsLambdaWebIntegration`](https://docs.sentry.io/platforms/javascript/guides/node/configuration/integrations/awslambdaweb/)
adds Lambda metadata to your errors and spans.

## Smaller deployment packages

If you deploy your function with its `node_modules` directory, you can remove the build tooling that the SDK installs but
does not load at runtime. Run this command after the install and before you package the function:

```sh
npm ci --omit=dev
npx @sentry/aws-serverless --prune
```

The command removes `@sentry/bundler-plugins` and the packages that only it needs. Do not use it if you load
`@sentry/aws-serverless/esbuild` from the same `node_modules` directory afterwards. Use `--dir <path>` for a different
directory and `--dry-run` to see the packages first.

## Documentation

- [Getting started](https://docs.sentry.io/platforms/javascript/guides/aws-lambda/)
- [Configuration](https://docs.sentry.io/platforms/javascript/guides/aws-lambda/configuration/)

## Support

- [Report a bug](https://github.com/getsentry/sentry-javascript/issues/new/choose)
- [Contributing](https://github.com/getsentry/sentry-javascript/blob/develop/CONTRIBUTING.md)
