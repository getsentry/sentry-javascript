import { createSentryBuildPluginManager } from '@sentry/bundler-plugins/core';
import type { BuildTimeOptionsBase } from '@sentry/core';
import { createSentryNitroModule } from '@sentry/server-utils/nitro';
import type { SentryNitroOptions as SentryNitroModuleOptions } from '@sentry/server-utils/nitro';
import type { NitroConfig } from 'nitro/types';
import { createNitroModule } from './module';

export type SentryNitroOptions = BuildTimeOptionsBase & Pick<SentryNitroModuleOptions, 'serverConfigFile'>;

/**
 * Modifies the passed in Nitro configuration with automatic build-time instrumentation.
 */
export function withSentryConfig(config: NitroConfig, sentryOptions?: SentryNitroOptions): NitroConfig {
  return addSentryNitroModules(config, sentryOptions ?? {});
}

/**
 * Sets up the Sentry Nitro module, useful for meta framework integrations.
 */
export function setupSentryNitroModule(
  config: NitroConfig,
  moduleOptions?: SentryNitroOptions,
  _serverConfigFile?: string,
): NitroConfig {
  // Framework SDKs add the code transform themselves and call `Sentry.init()` their own way.
  return addSentryNitroModules(config, { ...moduleOptions, buildTimeInstrumentation: false, serverConfigFile: false });
}

function addSentryNitroModules(config: NitroConfig, options: SentryNitroOptions): NitroConfig {
  // Set before Nitro resolves its config, so Nitro adds its tracing plugin itself.
  if (!config.tracingChannel) {
    config.tracingChannel = true;
  }

  config.modules = [
    ...(config.modules || []),
    createNitroModule(),
    createSentryNitroModule(options, { createBuildPluginManager: createSentryBuildPluginManager }),
  ];

  return config;
}
