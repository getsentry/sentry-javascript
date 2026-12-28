import { defineNuxtPlugin, useRouter } from '#imports';

export default defineNuxtPlugin(() => {
  useRouter().addRoute({
    path: '/added-by-plugin/:id',
    component: () => import('../pages/account/settings.vue'),
  });
});
