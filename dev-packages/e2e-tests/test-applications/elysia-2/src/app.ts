import * as Sentry from '@sentry/elysia';
import { Elysia } from 'elysia';

export function createApp(app: Elysia) {
  return Sentry.withElysia(app)
    .onRequest(({ request, set }) => {
      if (new URL(request.url).pathname === '/early') {
        set.status = 401;
        return 'Unauthorized';
      }
    })
    .get('/health', () => 'ok')
    .get('/users/:id', async ({ params }) => {
      await Promise.resolve();
      return params.id;
    })
    .get('/errors/:id', ({ params }) => {
      throw new Error(`Failed to load user ${params.id}`);
    })
    .get('/isolation/:id', async ({ params }) => {
      Sentry.setUser({ id: params.id });
      Sentry.setTag('user_id', params.id);
      await new Promise(resolve => setTimeout(resolve, 50));

      return {
        id: params.id,
        user: Sentry.getIsolationScope().getUser()?.id,
        tag: Sentry.getIsolationScope().getScopeData().tags.user_id,
      };
    })
    .get('/flush', async () => {
      await Sentry.flush();
      return 'flushed';
    })
    .use(Sentry.withElysia(new Elysia({ prefix: '/child' })).get('/health', () => 'child'));
}
