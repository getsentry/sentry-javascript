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
    .get('/teams/:team/users/:id', ({ params }) => params.id)
    .get('/errors/:id', ({ params }) => {
      throw new Error(`Failed to load user ${params.id}`);
    })
    .get('/status-error', ({ set }) => {
      set.status = 200;
      throw new Error('Error with 200 status');
    })
    .post('/post-error', () => {
      throw new Error('Post error');
    })
    .get('/string-error', () => {
      throw 'String error message';
    })
    .get('/client-error', ({ set }) => {
      set.status = 400;
      return { error: 'Bad Request' };
    })
    .get('/manual-spans', () => {
      Sentry.startSpan({ name: 'load-profile' }, () => {
        Sentry.startSpan({ name: 'decode-profile' }, () => {});
      });
      return 'ok';
    })
    .group('/with-middleware', group => group.onBeforeHandle(() => {}).get('/test', () => ({ middleware: true })))
    .post('/post', ({ body }) => ({ status: 'ok', body }))
    .get('/inbound-headers/:id', ({ request, params }) => ({
      headers: Object.fromEntries(request.headers.entries()),
      id: params.id,
    }))
    .get('/outgoing-fetch/:id', async ({ params }) => {
      const response = await fetch(`http://localhost:3030/inbound-headers/${params.id}`);
      return response.json();
    })
    .get('/outgoing-external-allowed', async () => {
      const response = await fetch('http://localhost:3040/external-allowed');
      return response.json();
    })
    .get('/outgoing-external-disallowed', async () => {
      const response = await fetch('http://localhost:3040/external-disallowed');
      return response.json();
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

export function createExternalApp(app: Elysia) {
  return app
    .get('/external-allowed', ({ request }) => ({ headers: Object.fromEntries(request.headers.entries()) }))
    .get('/external-disallowed', ({ request }) => ({ headers: Object.fromEntries(request.headers.entries()) }));
}
