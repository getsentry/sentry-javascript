import { consoleSandbox } from '@sentry/core';

/** Whether each auto-instrumentation target is on, by the name of the target. */
export type AutoInstrumentTargets = Record<string, boolean>;

/** The targets of the `autoInstrument` option of this plugin. */
export type BundlerPluginAutoInstrumentTargets = {
  reactRouter: boolean;
};

/**
 * The `autoInstrument` option of a Sentry build plugin.
 *
 * - `true` or not set: every target has its default.
 * - `false`: every target is off.
 * - An object: turns the targets that it names on or off. Every other target has its default.
 */
export type AutoInstrumentOption<Targets extends AutoInstrumentTargets = AutoInstrumentTargets> =
  | boolean
  | Partial<Targets>;

/**
 * Applies the `autoInstrument` option of the user to the defaults of the targets.
 *
 * A build plugin that sits on another one merges both sets of defaults before the call, its own
 * last, so that it can change a default of the plugin below it. It passes the option itself on to
 * that plugin, not this result, so that `false` also turns off the targets of the plugin below.
 */
export function resolveAutoInstrument<Targets extends AutoInstrumentTargets>(
  option: AutoInstrumentOption<Targets> | undefined,
  defaults: Targets,
): Targets {
  const targets: AutoInstrumentTargets = { ...defaults };

  if (option === false) {
    for (const target of Object.keys(targets)) {
      targets[target] = false;
    }
  } else if (typeof option === 'object') {
    for (const target of Object.keys(targets)) {
      const enabled = option[target];
      if (typeof enabled === 'boolean') {
        targets[target] = enabled;
      }
    }
  }

  return targets as Targets;
}

// TODO(v12): remove `warnOnIgnoredAutoInstrumentOption`
// An SDK can call it for each of its builds in one process.
const loggedIgnoredOptions = new Set<string>();

/**
 * Warns that the SDK ignores a deprecated option because the user also set `autoInstrument`. It
 * logs each warning once per process.
 *
 * @param deprecatedOption The name of the ignored option, e.g. `webpack.autoInstrumentMiddleware`.
 * @param replacement The name of the option to use instead, e.g. `autoInstrument.middleware`.
 * @param logWarning Called with the warning message. Defaults to `console.warn` with a `[Sentry]`
 * prefix. Pass a logger that adds its own prefix to route the warning through it.
 */
export function warnOnIgnoredAutoInstrumentOption(
  deprecatedOption: string,
  replacement: string,
  logWarning: (message: string) => void = message =>
    consoleSandbox(() => {
      console.warn(`[Sentry] ${message}`);
    }),
): void {
  const message = `\`${deprecatedOption}\` is ignored because \`autoInstrument\` is set. Use \`${replacement}\` instead.`;
  if (!loggedIgnoredOptions.has(message)) {
    loggedIgnoredOptions.add(message);
    logWarning(message);
  }
}
