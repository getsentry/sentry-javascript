import { sentrySvelteKit } from '@sentry/sveltekit/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    sentrySvelteKit({
      autoUploadSourceMaps: false,
      autoInstrument: { serverRoute: true, serverHooks: true, clientHooks: true },
    }),
    sveltekit(),
  ],
});
