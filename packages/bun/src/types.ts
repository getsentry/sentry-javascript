import type { BaseTransportOptions, ClientOptions, Options, RuntimeChannelInjectionOptions } from '@sentry/core';
import type { ServerRuntimeOptions } from '@sentry/core/server';

/**
 * Base options for the Sentry Bun SDK.
 */
export interface BaseBunOptions extends ServerRuntimeOptions {
  /**
   * Controls whether the SDK registers its own Sentry OpenTelemetry tracer provider.
   *
   * When `false` (the default), no tracer provider is set up. The SDK isolates scopes with a native
   * AsyncLocalStorage context strategy and still emits spans via its own instrumentation, but spans
   * created through `@opentelemetry/api` are not captured.
   *
   * When `true`, the SDK registers its own `SentryTracerProvider` (and `SentryPropagator`) as the
   * global OpenTelemetry tracer provider, so spans created through `@opentelemetry/api` become Sentry
   * spans. If you run your own tracer provider, keep this `false` so the SDK does not register a
   * competing provider; note the SDK no longer feeds spans into a user-owned provider, so those spans
   * stay in your OpenTelemetry pipeline.
   *
   * @default false
   */
  enableOpenTelemetrySetup?: boolean;

  /**
   * Controls whether the SDK instruments supported modules (e.g. Express) when they load in
   * `bun run`, so they emit the diagnostics channels that the channel-based integrations
   * subscribe to. Needs Bun 1.5 or later.
   *
   * Set this to `false` to opt out, for example when you build your app with `@sentry/bun/plugin`.
   *
   * `exclude` is an escape hatch. Use it with great caution, only when instrumenting a library breaks
   * your app and nothing else works. Do not use it to improve performance. The libraries of the
   * integrations you name are not instrumented at all, so Sentry records no data for them.
   *
   * `exclude` has no effect when you load `@sentry/bun/import` before `init()`, or on packages that a
   * Sentry bundler plugin instruments at build time. For those, use its `buildTimeInstrumentation`
   * option.
   *
   * When tracing is off, packages that only need tracing are left out, unless you pass their
   * integration to `integrations`. Set `includeTracingOnly` to `true` to instrument them anyway.
   *
   * @default true
   */
  enableRuntimeChannelInjection?: boolean | RuntimeChannelInjectionOptions;

  /**
   * Override the runtime name reported in events.
   * Defaults to 'bun' with the current Bun version if not specified.
   *
   * @hidden This is primarily used internally to support SDKs wrapping the Bun SDK, like Elysia.
   */
  runtime?: { name: string; version?: string };
}

/**
 * Configuration options for the Sentry Bun SDK
 * @see @sentry/core Options for more information.
 */
export interface BunOptions extends Options<BaseTransportOptions>, BaseBunOptions {
  /**
   * A URL to send this server's own envelopes to instead of the Sentry ingest URL. To serve the managed tunnel for the
   * browser, use `serveTunnelIntegration`.
   */
  tunnel?: string;
}

/**
 * Configuration options for the Sentry Bun SDK Client class
 * @see BunClient for more information.
 */
export interface BunClientOptions extends ClientOptions<BaseTransportOptions>, BaseBunOptions {}
