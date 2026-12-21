import type { Client, ClientOptions } from '@sentry/core';
import { captureException, getClient } from '@sentry/core';
import { defineNuxtPlugin } from 'nuxt/app';
import { isIgnoredNuxtError } from '../utils/isIgnoredNuxtError';

// Replaces the Nitro `error` hook, which the Vite server does not have.
export default defineNuxtPlugin(nuxtApp => {
  nuxtApp.hook('app:rendered', ({ ssrContext }) => {
    const error = ssrContext?.payload.error;
    // `ssrContext.error` marks the render of the error page, which has the same error in its payload.
    if (!error || ssrContext.error || isIgnoredNuxtError(error)) {
      return;
    }

    const client = getClient<Client<ClientOptions & { enableNitroErrorHandler?: boolean }>>();
    if (client?.getOptions().enableNitroErrorHandler === false) {
      return;
    }

    // TODO: Check if server and browser issues group together when we capture the original error instead of the wrapper
    // from Nuxt or h3. If so, also change `captureErrorHook.ts`. It's possible that existing server issues re-group.
    captureException(error, { mechanism: { handled: false, type: 'auto.function.nuxt.render' } });
  });
});
