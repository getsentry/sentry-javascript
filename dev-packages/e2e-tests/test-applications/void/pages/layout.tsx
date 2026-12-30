import * as Sentry from '@sentry/react';
import { Link, useRouter } from '@void/react';
import type { ReactNode } from 'react';

if (typeof window !== 'undefined') {
  Sentry.init({
    dsn: 'https://username@domain/123',
    environment: 'qa',
    tunnel: 'http://localhost:3031/',
    integrations: [Sentry.voidRouterBrowserTracingIntegration()],
    tracesSampleRate: 1.0,
  });
}

export default function Layout({ children }: { children: ReactNode }) {
  const router = useRouter();

  return (
    <main>
      <Link href="/users/42">User</Link>
      <Link href="/users/42" prefetch>
        Prefetched user
      </Link>
      <Link href="/old-user">Old user</Link>
      <Link href="/moved">Moved</Link>
      <Link href="/moved?to=/users/42">Moved to user</Link>
      <Link href="/slow">Slow</Link>
      <Link href="/static">Static</Link>
      <button onClick={() => router.visit('/users/42', { resolveOn: 'data' })}>Visit</button>
      {children}
    </main>
  );
}
