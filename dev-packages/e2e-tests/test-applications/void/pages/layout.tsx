import * as Sentry from '@sentry/react';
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
  return <main>{children}</main>;
}
