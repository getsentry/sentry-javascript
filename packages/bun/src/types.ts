import type { ClientOptions, Options } from '@sentry/core';
import type { ServerRuntimeOptions } from '@sentry/core/server';
import type { BunTransportOptions } from './transports';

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
   * subscribe to. Needs Bun 1.4.6 or later.
   *
   * Set this to `false` to opt out, for example when you build your app with `@sentry/bun/plugin`.
   *
   * @default true
   */
  enableRuntimeChannelInjection?: boolean;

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
export interface BunOptions extends Options<BunTransportOptions>, BaseBunOptions {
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
export interface BunClientOptions extends ClientOptions<BunTransportOptions>, BaseBunOptions {}
