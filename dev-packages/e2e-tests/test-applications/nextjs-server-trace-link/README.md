# nextjs-server-trace-link (prototype)

Hack app for the "pageload starts its own trace and links to the server trace" prototype. It sends real
traces to a throwaway Sentry project (org `sentry-junior`, project `nextjs-trace-links`) unless you set a DSN.
No Playwright tests.

- DSN: `NEXT_PUBLIC_SENTRY_DSN` (client, inlined at `next build` time) and `SENTRY_DSN` (server, falls back to
  `NEXT_PUBLIC_SENTRY_DSN`). No `tunnel` or `tracePropagationTargets` is set, so the default same-origin propagation applies.

- `/users/[id]`: force-dynamic page, ~150ms delay plus a server-side fetch to `/api/user/[id]`
- `UserDetails` (client): 3 fetches to `/api/user/[id]` on pageload, and a `<Link>` to the other user
- `proxy.ts`: runs on `/users/*` and `/api/user/*`, so the server traces get `middleware` spans
- `window.__sentryDebug`: root spans and `browser.request` spans (trace id, `sentry.server_trace`, links)

How it was run for the prototype, without verdaccio:

1. `pnpm run build:dev:filter @sentry/browser`, then `pnpm pack` in `packages/core`, `packages/browser-utils`
   and `packages/browser`.
2. Copy this app somewhere else, set `"@sentry/nextjs": "11.27.0"` (drop `@sentry/core`) and add to
   `pnpm-workspace.yaml`:
   ```yaml
   overrides:
     '@sentry/core': 'file:/tmp/tgz/sentry-core-11.27.0.tgz'
     '@sentry/browser-utils': 'file:/tmp/tgz/sentry-browser-utils-11.27.0.tgz'
     '@sentry/browser': 'file:/tmp/tgz/sentry-browser-11.27.0.tgz'
   ```
   Without the overrides you get the stock SDK ("before").
3. `pnpm install && NEXT_PUBLIC_SENTRY_ENVIRONMENT=after pnpm build && pnpm start`
