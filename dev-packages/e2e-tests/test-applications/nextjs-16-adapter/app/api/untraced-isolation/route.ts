import * as Sentry from '@sentry/nextjs';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get('id');

  if (id === 'cold') {
    Sentry.setUser({ id: 'user-of-cold-request' });
  }
  Sentry.addBreadcrumb({ message: `route breadcrumb ${id}` });
  Sentry.captureException(new Error(`Untraced route error ${id}`));

  return Response.json({ id });
}
