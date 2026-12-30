import type { InstrumentationConfig } from '../apmTypes';
import { getModuleNames } from './module-names';
import { registrationOnly } from './registration-only';

const name = '@flue/runtime';

/**
 * Flue 2 publishes no diagnostics channels and needs none: it is instrumented by registering with
 * `instrument()`, not by patching call sites. Transforming the entry is only how the module's
 * integration gets registered at evaluation time, which is what installs it on a bundler-only SDK
 * like `@sentry/cloudflare`. With `selfProvidedModules`, the entry also publishes its namespace.
 *
 * Flue 3 has no `instrument()`. It runs each agent instance on a pi-durable Harness, which
 * `piDurableIntegration` traces, but pi-durable does not know the name of the Flue agent.
 * `FlueInstance.harnessOptions(setup)` builds the options of that Harness from the instance, on Node
 * and on Cloudflare. The class lives only in a content-hashed chunk (`dist/instance-CdcSjz8V.mjs` in
 * 3.0.0-beta.2). The hash has a fixed length, which keeps other chunks such as
 * `dist/instance-http-CXWyLBWM.mjs` out.
 */
export const flueConfig = /* @__PURE__ */ (() =>
  [
    registrationOnly({ name, versionRange: '>=2.0.0 <3.0.0', filePath: 'dist/index.mjs' }),
    {
      channelName: 'harnessOptions',
      module: { name, versionRange: '>=3.0.0-0 <4.0.0', filePath: /^dist\/instance-[\w-]{8}\.mjs$/ },
      functionQuery: { className: 'FlueInstance', methodName: 'harnessOptions', kind: 'Sync' as const },
    },
  ] satisfies InstrumentationConfig[])();

export const flueModuleNames = /* @__PURE__ */ getModuleNames(flueConfig);

export const flueChannels = {
  FLUE_HARNESS_OPTIONS: 'orchestrion:@flue/runtime:harnessOptions',
} as const;
