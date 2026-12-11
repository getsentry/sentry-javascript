import { describe, expect, it } from 'vitest';
import { resolveAutoInstrument } from '../../src/core/auto-instrument';

const DEFAULTS = { load: true, serverRoute: false };

describe('resolveAutoInstrument', () => {
  it.each([[undefined], [true], [{}]])('gives the defaults for %j', option => {
    expect(resolveAutoInstrument(option, DEFAULTS)).toEqual({ load: true, serverRoute: false });
  });

  it('turns every target off for `false`', () => {
    expect(resolveAutoInstrument(false, { load: true, serverRoute: true })).toEqual({
      load: false,
      serverRoute: false,
    });
  });

  it('applies the targets that the option names', () => {
    expect(resolveAutoInstrument({ load: false, serverRoute: true }, DEFAULTS)).toEqual({
      load: false,
      serverRoute: true,
    });
  });

  it('keeps the default of a target that the option sets to `undefined`', () => {
    expect(resolveAutoInstrument({ load: undefined }, DEFAULTS)).toEqual({ load: true, serverRoute: false });
  });

  it('leaves out a target that the defaults do not have', () => {
    const option: Record<string, boolean> = { load: false, reactRouter: false };
    expect(resolveAutoInstrument(option, DEFAULTS)).toEqual({ load: false, serverRoute: false });
  });

  it('lets a later set of defaults replace an earlier one', () => {
    const pluginDefaults = { reactRouter: true };
    const sdkDefaults = { reactRouter: false, load: true };
    expect(resolveAutoInstrument({ load: false }, { ...pluginDefaults, ...sdkDefaults })).toEqual({
      reactRouter: false,
      load: false,
    });
  });

  it('does not change the defaults', () => {
    const defaults = { load: true };
    resolveAutoInstrument(false, defaults);
    expect(defaults).toEqual({ load: true });
  });
});
