import * as Sentry from '@sentry/react';
import * as React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import Index from './pages/Index';
import Projects from './pages/Projects';
import Settings from './pages/Settings';
import User from './pages/User';

Sentry.init({
  environment: 'qa', // dynamic sampling bias to keep transactions
  dsn: import.meta.env.PUBLIC_E2E_TEST_DSN,
  integrations: [Sentry.browserTracingIntegration()],
  tracesSampleRate: 1.0,
  release: 'e2e-test',
  tunnel: 'http://localhost:3031',
});

// The Sentry Vite plugin wraps `Routes` and `useRoutes` at build time.
const root = ReactDOM.createRoot(document.getElementById('root') as HTMLElement);
root.render(
  <BrowserRouter>
    <Routes>
      <Route path="/" element={<Index />} />
      <Route path="/users/:id" element={<User />} />
      <Route path="/projects/:projectId/*" element={<Projects />} />
      <Route path="/settings/*" element={<Settings />} />
    </Routes>
  </BrowserRouter>,
);
