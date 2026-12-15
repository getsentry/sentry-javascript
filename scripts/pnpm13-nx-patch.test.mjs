import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const nxRoot = path.dirname(require.resolve('nx/package.json'));
const nxRequire = createRequire(path.join(nxRoot, 'package.json'));
const { dump } = nxRequire('@zkochan/js-yaml');
const { parseAndNormalizePnpmLockfile } = require(
  path.join(nxRoot, 'dist/src/plugins/js/lock-file/utils/pnpm-normalizer.js'),
);
const { getPnpmLockfileNodes, getPnpmLockfileDependencies } = require(
  path.join(nxRoot, 'dist/src/plugins/js/lock-file/pnpm-parser.js'),
);

function lockfile(packages, projects = { '.': {} }) {
  return dump({ lockfileVersion: '13.0', projects, packages });
}

const packages = {
  'adapter@1.0.0': {
    integrity: 'sha512-adapter',
    dependencies: { helper: '1.0.0' },
    optionalDependencies: { optional: '1.0.0' },
    peerDependencies: { provider: { specifier: '^1 || ^2' }, missing: { specifier: '*', optional: true } },
    snapshots: [
      { peerDependencies: { provider: { version: '1.0.0' } } },
      { peerDependencies: { provider: { version: '2.0.0' } } },
    ],
  },
  'helper@1.0.0': { integrity: 'sha512-helper' },
  'optional@1.0.0': { integrity: 'sha512-optional' },
  'provider@1.0.0': { integrity: 'sha512-provider1' },
  'provider@2.0.0': { integrity: 'sha512-provider2' },
};

describe('temporary Nx pnpm 13 patch', () => {
  it('resolves workspace links, npm aliases, pinned versions, and peer-qualified project references', () => {
    const result = parseAndNormalizePnpmLockfile(
      lockfile(packages, {
        '.': {
          devDependencies: {
            '@sentry/core': 'workspace:*',
            aliased: 'npm:adapter@1.0.0',
            helper: { specifier: '^1.0.0', version: '1.0.0', with: { provider: '1.0.0' } },
          },
        },
        'packages/core': {},
      }),
    );
    expect(result.importers['.']).toEqual({
      devDependencies: {
        '@sentry/core': 'link:packages/core',
        aliased: 'adapter@1.0.0',
        helper: '1.0.0',
      },
      specifiers: { '@sentry/core': 'workspace:*', aliased: 'npm:adapter@1.0.0', helper: '^1.0.0' },
    });
  });

  it('keeps graph edges for every peer context and optional dependency', () => {
    const content = lockfile(packages);
    const { nodes, keyMap } = getPnpmLockfileNodes(content, 'pnpm13-patch-contexts');
    const edges = getPnpmLockfileDependencies(
      content,
      'pnpm13-patch-contexts',
      {
        externalNodes: nodes,
        projects: {},
      },
      keyMap,
    );
    expect(Object.values(nodes).filter(node => node.data.packageName === 'adapter')).toHaveLength(1);
    for (const target of ['npm:helper', 'npm:optional', 'npm:provider@1.0.0', 'npm:provider@2.0.0']) {
      expect(edges).toContainEqual({ source: 'npm:adapter', target, type: 'static' });
    }
    expect(edges.some(edge => edge.target.includes('missing'))).toBe(false);
    expect(nodes['npm:adapter'].data.hash).toBe('sha512-adapter');
  });

  it('includes inherited peer bindings and transitive peers', () => {
    const result = parseAndNormalizePnpmLockfile(
      lockfile({
        'adapter@1.0.0': {
          integrity: 'sha512-adapter',
          peerDependencies: { provider: { specifier: '*', version: '1.0.0' } },
          snapshots: [{}, { peerDependencies: { helper: { version: '1.0.0', below: true } } }],
        },
      }),
    );
    expect(result.packages['adapter@1.0.0'].dependencies).toEqual({ provider: '1.0.0' });
    expect(result.packages['adapter@1.0.0(nx_snapshot_1)'].dependencies).toEqual({
      provider: '1.0.0',
      helper: '1.0.0',
    });
  });

  it('continues reading v9 lockfiles', () => {
    const result = parseAndNormalizePnpmLockfile(
      dump({
        lockfileVersion: '9.0',
        importers: { '.': { dependencies: { helper: { specifier: '^1.0.0', version: '1.0.0' } } } },
        packages: { 'helper@1.0.0': { resolution: { integrity: 'sha512-helper' } } },
        snapshots: { 'helper@1.0.0': {} },
      }),
    );
    expect(result.importers['.'].dependencies.helper).toBe('1.0.0');
    expect(result.packages['helper@1.0.0'].resolution.integrity).toBe('sha512-helper');
  });
});
