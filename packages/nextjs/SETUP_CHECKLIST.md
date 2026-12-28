# Sentry Next.js SDK: setup checklist

This is Sentry's official setup guidance, shipped in the `@sentry/nextjs` package and maintained by Sentry with the SDK. It matches the agent setup guide at https://docs.sentry.io/ai/agent-setup/get-started.md.

A Next.js app runs in three places, and each needs its own `Sentry.init()`: the browser (`instrumentation-client.ts`), the Node.js server (`sentry.server.config.ts`) and the edge runtime (`sentry.edge.config.ts`). Set the items below in all three unless an item says otherwise.

## Required

- **Errors.** This is Sentry's core product. Set it up unless the user asked you not to. It needs a DSN: if the user hasn't given you one and you can't get one yourself, ask for it. Read it from an environment variable (`NEXT_PUBLIC_SENTRY_DSN`, which the browser config can read too) and don't commit it. Before you finish, send a test error and check that it arrives.
- **The files that connect Sentry to Next.js.**
  - `instrumentation.ts` with a `register()` that imports the server or edge config for `process.env.NEXT_RUNTIME`, and `export const onRequestError = Sentry.captureRequestError;` so errors in Server Components, route handlers and server actions are reported.
  - `instrumentation-client.ts` with the browser `Sentry.init()`, and `export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;`.
  - `app/global-error.tsx` that calls `Sentry.captureException(error)`, so React render errors are reported. In an app that uses the Pages Router, the file is `pages/_error.tsx`, and it calls `Sentry.captureUnderscoreErrorException`.
  - `next.config` wrapped with `withSentryConfig(nextConfig, { ... })`. Import `withSentryConfig` from `@sentry/nextjs/config`.

## Recommended

Turn these on unless the user asked you not to. Sentry links errors, traces, logs and replays, so an error shows the request that caused it, the logs around it and what the user did. Traces, logs and replays count against the project's quota, and logs and replays can hold user data, so tell the user what you turned on.

- **Tracing.** Shows which request caused an error and where the time went, from the browser through the server. Set `tracesSampleRate` by environment in all three configs: `1.0` locally, so you can see a trace when you verify, and a low rate in production (`0.1` is a common start) unless the project already has one. Don't default it to `0` or leave it out: both send no traces at all.
- **Logs.** Add `Sentry.consoleLoggingIntegration()` to `integrations` in the server and edge configs to send the app's `console` output, and in the browser config if the user wants browser logs too. Logs need no option of their own: Sentry gets them once something sends them. If the app logs a lot, or its info logs can hold user data, send only warnings and errors with `Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] })`. To change or drop a log before it is sent, set `beforeSendLog` in `Sentry.init()`: it gets each log and returns the log, or `null` to drop it. You can also call `Sentry.logger.info(...)` directly. The app's logs then show up next to the errors they belong to.
- **Session Replay** (browser config only). Shows what the user did before an error. Add `Sentry.replayIntegration()` to `integrations` and set `replaysOnErrorSampleRate: 1.0` and `replaysSessionSampleRate: 0.1`. Replay masks all text and inputs by default.
- **Environment.** It keeps production issues separate from local ones. Leave `environment` out of the configs unless the app has its own environment setting. The server and edge configs read `SENTRY_ENVIRONMENT`, then Vercel's environment (so a preview deploy is `preview`, not `production`), then `NODE_ENV`. The browser reads Vercel's environment, then `NODE_ENV`: it can't see `SENTRY_ENVIRONMENT`.
- **Source maps.** Without them, stack traces from production point at minified code. `withSentryConfig` uploads them during `next build` when it has `org`, `project` and an auth token in `SENTRY_AUTH_TOKEN`. The user has to create the token, so tell them what is missing and don't commit it.

To tell production from local runs, use a check the app already has, such as `NODE_ENV` or its own environment setting. Don't add a new variable that nothing sets.

```ts
// sentry.server.config.ts
import * as Sentry from '@sentry/nextjs';

const isProduction = process.env.NODE_ENV === 'production';

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  tracesSampleRate: isProduction ? 0.1 : 1.0,
  integrations: [Sentry.consoleLoggingIntegration()],
});
```

Sentry scrubs common sensitive fields, such as passwords and tokens, on the server. That applies to logs too.

## Situational

Do the Required and Recommended items first. Then look at the ones below. Set them up only when the project matches.

- **Crons**, if the app has scheduled jobs. Sentry alerts when a job fails or doesn't run. Wrap the job, for example the body of a Vercel Cron route, with `Sentry.withMonitor("job-name", () => job(), { schedule: { type: "crontab", value: "0 * * * *" } })`, with the job's own schedule. For Vercel Cron jobs in `vercel.json` there is also `_experimental: { vercelCronsMonitoring: true }` in the `withSentryConfig` options, which monitors all of them without code. It is experimental, so say so if you use it.
- **AI monitoring**, if the app calls an LLM. Once tracing is on, Sentry traces the common LLM SDKs and agent frameworks automatically, such as OpenAI, Anthropic and the Vercel AI SDK, so don't add spans for them by hand. Prompts and responses are recorded by default in this version, so tell the user, and set `dataCollection: { genAI: { inputs: false, outputs: false } }` if they don't want that.
- **Ad blockers**, if the app's users are likely to run them. Set `tunnel: true` in the browser `Sentry.init()` and add `Sentry.serveTunnelIntegration()` to `integrations` in the server `Sentry.init()`, so browser events go through the app's own domain.
- **Metrics**, if the user wants to track counts or values over time (signups, queue depth). Call `Sentry.metrics.count(...)`, `gauge(...)` or `distribution(...)` where they happen.

## Before you finish

Tell the user what you set up, the trace sample rate you chose for each environment, which logs you send, whether Session Replay is on, and which situational items you included and why.

Then set `_experiments: { agentSetupComplete: true }` in the server config's `Sentry.init()`. It tells the SDK the setup has been checked, so it stops pointing coding agents to this file. If your configs share their options, set it in the server config file itself: `Sentry.init({ ...sharedOptions, _experiments: { agentSetupComplete: true } })`.
