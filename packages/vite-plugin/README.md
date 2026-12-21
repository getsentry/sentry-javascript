<p align="center">
  <a href="https://sentry.io/?utm_source=github&utm_medium=logo" target="_blank">
    <picture>
      <source srcset="https://sentry-brand.storage.googleapis.com/sentry-logo-white.png" media="(prefers-color-scheme: dark)" />
      <source srcset="https://sentry-brand.storage.googleapis.com/sentry-wordmark-dark-280x84.png" media="(prefers-color-scheme: light), (prefers-color-scheme: no-preference)" />
      <img src="https://sentry-brand.storage.googleapis.com/sentry-wordmark-dark-280x84.png" alt="Sentry" width="280">
    </picture>
  </a>
</p>

# Sentry Vite Plugin

A Vite plugin that uploads source maps to Sentry and injects release and Debug ID information into your bundles.

This package re-exports `@sentry/bundler-plugins/vite`.

## Installation

```bash
npm install @sentry/vite-plugin --save-dev
```

## Usage

```js
// vite.config.js
import { defineConfig } from 'vite';
import { sentryVitePlugin } from '@sentry/vite-plugin';

export default defineConfig({
  build: {
    sourcemap: true,
  },
  plugins: [
    sentryVitePlugin({
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
      authToken: process.env.SENTRY_AUTH_TOKEN,
    }),
  ],
});
```

## Plugin API

The plugin named `sentry-vite-plugin` exposes an `api` for other Vite plugins. `api.skipEnvironment(predicate)` turns
off debug ID injection and the source map upload in the Vite environments that `predicate` matches, such as an
environment whose output another environment bundles again. Call it before Vite resolves the plugins of each
environment, at the latest in a `configResolved` hook:

```js
const myPlugin = {
  name: 'my-plugin',
  configResolved(config) {
    for (const plugin of config.plugins) {
      if (plugin.name === 'sentry-vite-plugin') {
        plugin.api?.skipEnvironment(environment => environment.name === 'intermediate');
      }
    }
  },
};
```

## Documentation

- [Uploading source maps](https://docs.sentry.io/platforms/javascript/sourcemaps/uploading/)

## Support

- [Report a bug](https://github.com/getsentry/sentry-javascript/issues/new/choose)
- [Contributing](https://github.com/getsentry/sentry-javascript/blob/develop/CONTRIBUTING.md)
