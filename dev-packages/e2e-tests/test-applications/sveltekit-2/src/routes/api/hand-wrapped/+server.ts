import { wrapServerRouteWithSentry } from '@sentry/sveltekit';

export const GET = wrapServerRouteWithSentry(async () => {
  return new Response(JSON.stringify({ ok: true }));
});
