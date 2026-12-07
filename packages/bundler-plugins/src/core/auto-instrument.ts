/** Whether each auto-instrumentation target is on, by the name of the target. */
export type AutoInstrumentTargets = Record<string, boolean>;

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
