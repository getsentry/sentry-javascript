import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const scriptPath = '.agents/skills/fix-security-vulnerability/scripts/classify-alerts.mjs';
const fixtures = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) {
    rmSync(fixture, { recursive: true, force: true });
  }
});

function writeJSON(root, path, value) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

function link(root, source, destination) {
  const path = join(root, destination);
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(join(root, source), path, 'dir');
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dependabot-classifier-'));
  fixtures.push(root);
  mkdirSync(dirname(join(root, scriptPath)), { recursive: true });
  cpSync(resolve(scriptPath), join(root, scriptPath));
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  symlinkSync(dirname(require.resolve('semver/package.json')), join(root, 'node_modules/semver'), 'dir');

  const alerts = [
    { number: 1, package: 'child', manifest: 'pnpm-lock.yaml', vulnerable_range: '<2.0.0', severity: 'high' },
    { number: 2, package: 'tooling-only', manifest: 'pnpm-lock.yaml', vulnerable_range: '<2.0.0', severity: 'low' },
  ];
  mkdirSync(join(root, 'bin'));
  writeFileSync(
    join(root, 'bin/gh'),
    `#!${process.execPath}\nconsole.log(${JSON.stringify(alerts.map(a => JSON.stringify(a)).join('\n'))});\n`,
    { mode: 0o755 },
  );
  writeJSON(root, 'packages/sdk/package.json', {
    name: '@fixture/sdk',
    version: '1.0.0',
    dependencies: { parent: '1.0.0' },
    devDependencies: { 'tooling-only': '1.0.0' },
    optionalDependencies: { 'not-installed': '1.0.0' },
  });
  return root;
}

function run(root) {
  return spawnSync(process.execPath, [join(root, scriptPath)], {
    cwd: root,
    env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}` },
    encoding: 'utf8',
  });
}

function readOutput(root, name) {
  return JSON.parse(readFileSync(join(root, name), 'utf8'));
}

describe('Dependabot alert classification', () => {
  it('finds vulnerable transitive versions through pnpm links instead of an unrelated root copy', () => {
    const root = fixture();
    const store = 'node_modules/.pnpm/parent@1.0.0/node_modules';
    writeJSON(root, `${store}/parent/package.json`, {
      name: 'parent',
      version: '1.0.0',
      dependencies: { child: '1.0.0' },
    });
    writeJSON(root, `${store}/child/package.json`, {
      name: 'child',
      version: '1.0.0',
      exports: { '.': './index.js' },
      dependencies: { parent: '1.0.0' },
    });
    writeJSON(root, 'node_modules/child/package.json', { name: 'child', version: '2.0.0' });
    link(root, `${store}/parent`, 'packages/sdk/node_modules/parent');

    const result = run(root);

    expect(result.status).toBe(0);
    expect(readOutput(root, 'fix-candidates-runtime.json').map(a => a.number)).toEqual([1]);
    expect(readOutput(root, 'noise.json').map(a => a.number)).toEqual([2]);
    expect(readOutput(root, 'fix-candidates-dev.json')).toEqual([]);
  });

  it('still resolves dependencies from a hoisted installation', () => {
    const root = fixture();
    writeJSON(root, 'node_modules/parent/package.json', {
      name: 'parent',
      version: '1.0.0',
      dependencies: { child: '1.0.0' },
    });
    writeJSON(root, 'node_modules/child/package.json', { name: 'child', version: '1.0.0' });

    const result = run(root);

    expect(result.status).toBe(0);
    expect(readOutput(root, 'fix-candidates-runtime.json').map(a => a.number)).toEqual([1]);
    expect(readOutput(root, 'noise.json').map(a => a.number)).toEqual([2]);
  });

  it('aborts without dismissal candidates when a required production dependency is missing', () => {
    const root = fixture();
    writeJSON(root, 'node_modules/parent/package.json', {
      name: 'parent',
      version: '1.0.0',
      dependencies: { child: '1.0.0' },
    });

    const result = run(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('REQUIRED production dep(s)');
    expect(result.stderr).toContain('child');
    expect(existsSync(join(root, 'noise.json'))).toBe(false);
    expect(existsSync(join(root, 'fix-candidates-runtime.json'))).toBe(false);
    expect(existsSync(join(root, 'fix-candidates-dev.json'))).toBe(false);
  });
});
