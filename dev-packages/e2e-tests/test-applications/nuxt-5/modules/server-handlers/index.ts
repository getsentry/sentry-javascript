import { addServerHandler, createResolver, defineNuxtModule } from 'nuxt/kit';

// The Vite server runs no `server/` directory. It serves only module handlers with a `nuxt` variant.
export default defineNuxtModule({
  meta: { name: 'server-handlers' },
  setup() {
    const { resolve } = createResolver(import.meta.url);

    addServerHandler({ route: '/module-handler/user/:id', handler: { nuxt: resolve('./runtime/user') } });
    addServerHandler({ route: '/module-handler/error', handler: { nuxt: resolve('./runtime/error') } });
  },
});
