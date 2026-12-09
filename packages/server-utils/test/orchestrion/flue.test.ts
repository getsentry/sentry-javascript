import { createCodeTransformer } from '@apm-js-collab/code-transformer-bundler-plugins/core';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flueChannels, flueConfig } from '../../src/orchestrion/config/flue';

// The shape of the class in the `dist/instance-<hash>.mjs` chunk of `@flue/runtime` 3.0.0-beta.2.
const INSTANCE_CODE = `var FlueInstance = class FlueInstance {
  static harnessOptions({ options, registry }) {
    return { registry, settings: options.settings };
  }
};
export { FlueInstance };
`;

describe('Flue 3 orchestrion config', () => {
  // The Flue 2 entry of the config needs a custom transform that only the bundler plugins have.
  const transformer = createCodeTransformer({ instrumentations: flueConfig.filter(config => !config.transform) });
  let root: string;

  // The code transformer reads the version from the `package.json` on disk.
  const transformFlue = (
    version: string,
    code = INSTANCE_CODE,
    file = 'dist/instance-CdcSjz8V.mjs',
  ): ReturnType<typeof transformer.transform> => {
    const dir = join(root, version, 'node_modules', '@flue', 'runtime');
    mkdirSync(join(dir, 'dist'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@flue/runtime', version, type: 'module' }));
    return transformer.transform(code, join(dir, file));
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'orch-flue-'));
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it.each(['3.0.0-beta.2', '3.0.0', '3.4.1'])(
    'instruments `FlueInstance.harnessOptions()` of @flue/runtime %s',
    version => {
      expect(transformFlue(version)?.code).toContain(flueChannels.FLUE_HARNESS_OPTIONS);
    },
  );

  // The transformer throws when a matched file has no `FlueInstance.harnessOptions()`, and the bundler logs it.
  it('leaves the other `instance-*` chunks of @flue/runtime alone', () => {
    expect(transformFlue('3.0.0-beta.2', 'export const x = 1;\n', 'dist/instance-http-CXWyLBWM.mjs')).toBeNull();
  });
});
