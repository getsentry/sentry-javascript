import { readFile } from 'node:fs/promises';
import { parseSemver } from '@sentry/core';
import type { PluginContextLike } from '../rewriter';
import type { Logger } from './logger';
import { LIB_VERSION } from './version';

/**
 * Tells why a rule cannot add an import from `sdkPackage` to the module `id`, or `undefined` when it can.
 *
 * @param target The `autoInstrument` target of the rule.
 * @param library What the target instruments, for the warning.
 */
export type SdkVersionCheck = (
  sdkPackage: string,
  target: string,
  library: string,
  id: string,
  plugin: PluginContextLike | undefined,
) => Promise<string | undefined>;

/**
 * The bundler plugins and the SDKs have the same version, so an SDK that is older than the plugin may lack what a
 * rule imports from it. All rules of a plugin share one check, which warns about each outdated SDK package once.
 */
export function createSdkVersionCheck(
  logger: Pick<Logger, 'warn'>,
  pluginVersion: string = LIB_VERSION,
): SdkVersionCheck {
  const warned = new Set<string>();

  return async (sdkPackage, target, library, id, plugin) => {
    const resolved = await plugin?.resolve?.(`${sdkPackage}/package.json`, id).catch(() => null);
    if (!resolved) return `${sdkPackage} does not resolve`;

    const version = await readVersion(resolved.id.replace(/[?#].*$/, ''));
    if (!version) return `the version of ${sdkPackage} is unknown`;
    if (!isOlder(version, pluginVersion)) return undefined;

    const reason = `${sdkPackage} ${version} is older than the Sentry bundler plugin ${pluginVersion}`;
    if (!warned.has(sdkPackage)) {
      warned.add(sdkPackage);
      logger.warn(
        `${reason}, so ${library} was not instrumented. Update ${sdkPackage} to ${pluginVersion}, or set autoInstrument: { ${target}: false }.`,
      );
    }
    return reason;
  };
}

async function readVersion(packageJson: string): Promise<string | undefined> {
  try {
    const { version } = JSON.parse(await readFile(packageJson, 'utf8')) as { version?: unknown };
    return typeof version === 'string' && parseSemver(version).major !== undefined ? version : undefined;
  } catch {
    return undefined;
  }
}

function isOlder(version: string, than: string): boolean {
  const a = parseSemver(version);
  const b = parseSemver(than);
  for (const part of ['major', 'minor', 'patch'] as const) {
    const difference = Number(a[part]) - Number(b[part]);
    if (difference !== 0) return difference < 0;
  }
  if (!a.prerelease || a.prerelease === b.prerelease) return false;
  return !b.prerelease || a.prerelease.localeCompare(b.prerelease, 'en', { numeric: true }) < 0;
}
