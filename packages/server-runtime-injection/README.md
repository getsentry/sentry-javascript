<p align="center">
  <a href="https://sentry.io/?utm_source=github&utm_medium=logo" target="_blank">
    <picture>
      <source srcset="https://sentry-brand.storage.googleapis.com/sentry-logo-white.png" media="(prefers-color-scheme: dark)" />
      <source srcset="https://sentry-brand.storage.googleapis.com/sentry-wordmark-dark-280x84.png" media="(prefers-color-scheme: light), (prefers-color-scheme: no-preference)" />
      <img src="https://sentry-brand.storage.googleapis.com/sentry-wordmark-dark-280x84.png" alt="Sentry" width="280">
    </picture>
  </a>
</p>

# Sentry Server Runtime Injection

[![npm version](https://img.shields.io/npm/v/@sentry/server-runtime-injection.svg)](https://www.npmjs.com/package/@sentry/server-runtime-injection)

Runtime instrumentation for Sentry’s JavaScript server SDKs.

> [!WARNING]
> Do not use this package directly. It is internal to Sentry’s JavaScript SDKs, is not part of the public API, and may
> change in any release without following SemVer.
>
> Use the SDK for your platform instead, such as `@sentry/node` or `@sentry/nextjs`. See the
> [documentation](https://docs.sentry.io/platforms/javascript/) to find the right SDK and set it up.

> **Important:** this package must be kept **external** (not bundled) when bundling a server. Its
> runtime hook loads a transformer that self-references its own on-disk `node_modules` location;
> bundling it strips the transformer and breaks that self-reference. When you bundle your server,
> either keep `@sentry/server-runtime-injection` external, or rely on the build-time instrumentation
> from the Sentry bundler plugins instead.

## Documentation

- [JavaScript SDK documentation](https://docs.sentry.io/platforms/javascript/)

## Support

- [Report a bug](https://github.com/getsentry/sentry-javascript/issues/new/choose)
- [Contributing](https://github.com/getsentry/sentry-javascript/blob/develop/CONTRIBUTING.md)
