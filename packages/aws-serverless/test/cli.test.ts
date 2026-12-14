import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bin } from '../package.json';

const CLI = path.resolve(__dirname, '../bin/cli.mjs');

describe('cli --prune', () => {
  let projectDir: string;

  function writePackage(dir: string, name: string, dependencies: Record<string, string> = {}): void {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', dependencies }));
  }

  function installed(name: string): boolean {
    return fs.existsSync(path.join(projectDir, 'node_modules', name));
  }

  function setupProject(projectDependencies: Record<string, string>): void {
    const nodeModules = path.join(projectDir, 'node_modules');
    writePackage(projectDir, 'my-lambda', projectDependencies);
    writePackage(path.join(nodeModules, '@sentry/aws-serverless'), '@sentry/aws-serverless', { '@sentry/node': '*' });
    writePackage(path.join(nodeModules, '@sentry/node'), '@sentry/node', { '@sentry/bundler-plugins': '*' });
    writePackage(path.join(nodeModules, '@sentry/bundler-plugins'), '@sentry/bundler-plugins', {
      'only-tooling': '*',
      shared: '*',
    });
    writePackage(path.join(nodeModules, 'only-tooling'), 'only-tooling');
    writePackage(path.join(nodeModules, 'shared'), 'shared');
  }

  function run(...args: string[]): string {
    const { stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: projectDir });
    return stdout + stderr;
  }

  beforeEach(() => {
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-aws-serverless-cli-'));
  });

  afterEach(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
  });

  it('has a single bin target so that `npx @sentry/aws-serverless` can resolve it', () => {
    expect(Object.values(bin)).toEqual(['bin/cli.mjs']);
  });

  it('removes the build tooling and keeps packages that the project also needs', () => {
    setupProject({ '@sentry/aws-serverless': '*', shared: '*' });

    run('--prune');

    expect(installed('@sentry/bundler-plugins')).toBe(false);
    expect(installed('only-tooling')).toBe(false);
    expect(installed('shared')).toBe(true);
    expect(installed('@sentry/node')).toBe(true);
  });

  it('keeps the build tooling when the project depends on it', () => {
    setupProject({ '@sentry/aws-serverless': '*', '@sentry/bundler-plugins': '*' });

    expect(run('--prune')).toContain('Nothing to prune');

    expect(installed('@sentry/bundler-plugins')).toBe(true);
    expect(installed('only-tooling')).toBe(true);
  });

  it('does not delete with --dry-run', () => {
    setupProject({ '@sentry/aws-serverless': '*' });

    expect(run('--prune', '--dry-run')).toContain('@sentry/bundler-plugins@1.0.0');

    expect(installed('@sentry/bundler-plugins')).toBe(true);
  });
});
