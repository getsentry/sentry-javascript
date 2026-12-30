/* eslint-disable max-lines */

import {
  APP_START_TIME,
  CLOUD_ACCOUNT_ID,
  CLOUD_AVAILABILITY_ZONE,
  CLOUD_PLATFORM,
  CLOUD_PROVIDER,
  CLOUD_REGION,
  CULTURE_LOCALE,
  CULTURE_TIMEZONE,
  DEVICE_ARCHS,
  DEVICE_BOOT_TIME,
  DEVICE_CPU_DESCRIPTION,
  DEVICE_FREE_MEMORY,
  DEVICE_MEMORY_SIZE,
  DEVICE_PROCESSOR_COUNT,
  DEVICE_PROCESSOR_FREQUENCY,
  OS_BUILD,
  OS_KERNEL_VERSION,
  OS_NAME,
  OS_VERSION,
  PROCESS_RUNTIME_ENGINE_NAME,
  PROCESS_RUNTIME_ENGINE_VERSION,
} from '@sentry/conventions/attributes';
import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type {
  AppContext,
  CloudResourceContext,
  Contexts,
  CultureContext,
  DeviceContext,
  Event,
  IntegrationFn,
  OsContext,
} from '@sentry/core';
import { _INTERNAL_safeDateNow, defineIntegration, safeSetSpanJSONAttributes } from '@sentry/core';

export const readFileAsync = /* @__PURE__ */ promisify(readFile);
export const readDirAsync = /* @__PURE__ */ promisify(readdir);

const INTEGRATION_NAME = 'Context' as const;

const MEMORY_CACHE_TTL_MS = 1_000;

// These values come from the OS. By caching them for one second, we avoid unnecessary reads.
const getRss = /* @__PURE__ */ cacheBriefly(() => process.memoryUsage().rss);
const getAvailableMemory = /* @__PURE__ */ cacheBriefly(() =>
  typeof process.availableMemory === 'function' ? process.availableMemory() : undefined,
);
const getFreeMemory = /* @__PURE__ */ cacheBriefly(() => os.freemem());

interface DeviceContextOptions {
  cpu?: boolean;
  memory?: boolean;
}

interface ContextOptions {
  app?: boolean;
  os?: boolean;
  device?: DeviceContextOptions | boolean;
  culture?: boolean;
  cloudResource?: boolean;
}

const _nodeContextIntegration = ((options: ContextOptions = {}) => {
  const _options = {
    app: true,
    os: true,
    device: true,
    culture: true,
    cloudResource: true,
    ...options,
  };

  // Compute contexts eagerly (shared between tx and span paths)
  const appContext = _options.app ? getAppContext() : undefined;
  const deviceContext = _options.device ? getDeviceContext(_options.device) : undefined;
  const cultureContext = _options.culture ? getCultureContext() : undefined;
  const cloudResourceContext = _options.cloudResource ? getCloudResourceContext() : undefined;
  const osContextPromise = _options.os ? getOsContext() : undefined;

  // Map static context data to span attributes
  const cachedSpanAttributes: Record<string, unknown> = {
    [PROCESS_RUNTIME_ENGINE_NAME]: 'v8',
    [PROCESS_RUNTIME_ENGINE_VERSION]: process.versions.v8,
    ...contextsToSpanAttributes({
      app: appContext,
      device: deviceContext,
      culture: cultureContext,
      cloud_resource: cloudResourceContext,
    }),
  };

  if (osContextPromise) {
    osContextPromise
      .then(osCtx => Object.assign(cachedSpanAttributes, contextsToSpanAttributes({ os: osCtx })))
      .catch(() => {
        // Ignore - os attributes will be undefined
      });
  }

  // Build contexts for event processing (reuses same data, awaits async OS context)
  const contextsPromise: Promise<Contexts> = (async () => {
    const contexts: Contexts = {};
    if (osContextPromise) {
      contexts.os = await osContextPromise;
    }
    if (appContext) {
      contexts.app = appContext;
    }
    if (deviceContext) {
      contexts.device = deviceContext;
    }
    if (cultureContext) {
      contexts.culture = cultureContext;
    }
    if (cloudResourceContext) {
      contexts.cloud_resource = cloudResourceContext;
    }
    return contexts;
  })();

  async function addContext(event: Event): Promise<Event> {
    const updatedContext = _updateContext(await contextsPromise);

    event.contexts = {
      ...event.contexts,
      app: { ...updatedContext.app, ...event.contexts?.app },
      os: { ...updatedContext.os, ...event.contexts?.os },
      device: { ...updatedContext.device, ...event.contexts?.device },
      culture: { ...updatedContext.culture, ...event.contexts?.culture },
      cloud_resource: { ...updatedContext.cloud_resource, ...event.contexts?.cloud_resource },
    };

    return event;
  }

  return {
    name: INTEGRATION_NAME,
    processEvent(event) {
      return addContext(event);
    },
    processSegmentSpan(span) {
      safeSetSpanJSONAttributes(span, cachedSpanAttributes);
      safeSetSpanJSONAttributes(span, getDynamicSpanAttributes(appContext, deviceContext));
    },
  };
}) satisfies IntegrationFn;

/**
 * Adds context about the runtime, OS, device and app to events.
 */
export const nodeContextIntegration = /* @__PURE__ */ defineIntegration(_nodeContextIntegration);

/**
 * Wraps `read` so that its result is cached for one second (`MEMORY_CACHE_TTL_MS`).
 * Calls within that time return the cached value. The first call after it reads a new value.
 */
function cacheBriefly<T>(read: () => T): () => T {
  let cached: { value: T; readAt: number } | undefined;

  return () => {
    const now = _INTERNAL_safeDateNow();
    // `Math.abs` so that a system clock that moves backwards does not keep a stale value alive.
    if (!cached || Math.abs(now - cached.readAt) >= MEMORY_CACHE_TTL_MS) {
      cached = { value: read(), readAt: now };
    }
    return cached.value;
  };
}

/**
 * Updates the context with dynamic values that can change
 */
function _updateContext(contexts: Contexts): Contexts {
  // Only update properties if they exist

  if (contexts.app?.app_memory) {
    contexts.app.app_memory = getRss();
  }

  if (contexts.app?.free_memory) {
    const freeMemory = getAvailableMemory();
    if (freeMemory != null) {
      contexts.app.free_memory = freeMemory;
    }
  }

  if (contexts.device?.free_memory) {
    contexts.device.free_memory = getFreeMemory();
  }

  return contexts;
}

export function contextsToSpanAttributes(contexts: Contexts): Record<string, unknown> {
  const attrs: Record<string, unknown> = {};

  const { app, device, os: osCtx, culture, cloud_resource } = contexts;

  if (app) {
    if (app.app_start_time) {
      attrs[APP_START_TIME] = app.app_start_time;
    }
  }

  if (device) {
    if (device.arch) {
      attrs[DEVICE_ARCHS] = [device.arch];
    }
    if (device.boot_time) {
      attrs[DEVICE_BOOT_TIME] = device.boot_time;
    }
    if (device.memory_size != null) {
      attrs[DEVICE_MEMORY_SIZE] = device.memory_size;
    }
    if (device.processor_count != null) {
      attrs[DEVICE_PROCESSOR_COUNT] = device.processor_count;
    }
    if (device.cpu_description) {
      attrs[DEVICE_CPU_DESCRIPTION] = device.cpu_description;
    }
    if (device.processor_frequency != null) {
      attrs[DEVICE_PROCESSOR_FREQUENCY] = device.processor_frequency;
    }
  }

  if (osCtx) {
    if (osCtx.name) {
      attrs[OS_NAME] = osCtx.name;
    }
    if (osCtx.version) {
      attrs[OS_VERSION] = osCtx.version;
    }
    if (osCtx.kernel_version) {
      attrs[OS_KERNEL_VERSION] = osCtx.kernel_version;
    }
    if (osCtx.build) {
      // oxlint-disable-next-line typescript/no-deprecated -- Preserve the existing attribute name.
      attrs[OS_BUILD] = osCtx.build;
    }
  }

  if (culture) {
    if (culture.locale) {
      attrs[CULTURE_LOCALE] = culture.locale;
    }
    if (culture.timezone) {
      attrs[CULTURE_TIMEZONE] = culture.timezone;
    }
  }

  // CloudResourceContext already uses dot-notation keys matching span attribute conventions
  if (cloud_resource) {
    for (const [key, value] of Object.entries(cloud_resource)) {
      if (value != null) {
        attrs[key] = value;
      }
    }
  }

  return attrs;
}

export function getDynamicSpanAttributes(
  appContext: AppContext | undefined,
  deviceContext: DeviceContext | undefined,
): Record<string, unknown> {
  const attrs: Record<string, unknown> = {};

  if (appContext) {
    attrs['app.memory'] = getRss();
    const freeMemory = getAvailableMemory();
    if (freeMemory != null) {
      attrs['app.free_memory'] = freeMemory;
    }
  }

  // Only include if memory tracking was initially enabled (indicated by free_memory being set)
  if (deviceContext?.free_memory != null) {
    attrs[DEVICE_FREE_MEMORY] = getFreeMemory();
  }

  return attrs;
}

/**
 * Returns the operating system context.
 *
 * Based on the current platform, this uses a different strategy to provide the
 * most accurate OS information. Since this might involve spawning subprocesses
 * or accessing the file system, this should only be executed lazily and cached.
 *
 *  - On macOS (Darwin), this will execute the `sw_vers` utility. The context
 *    has a `name`, `version`, `build` and `kernel_version` set.
 *  - On Linux, this will try to load a distribution release from `/etc` and set
 *    the `name`, `version` and `kernel_version` fields.
 *  - On all other platforms, only a `name` and `version` will be returned. Note
 *    that `version` might actually be the kernel version.
 */
async function getOsContext(): Promise<OsContext> {
  const platformId = os.platform();
  switch (platformId) {
    case 'darwin':
      return getDarwinInfo();
    case 'linux':
      return getLinuxInfo();
    default:
      return {
        name: PLATFORM_NAMES[platformId] || platformId,
        version: os.release(),
      };
  }
}

function getCultureContext(): CultureContext | undefined {
  try {
    if (typeof process.versions.icu !== 'string') {
      // Node was built without ICU support
      return;
    }

    // Check that node was built with full Intl support. Its possible it was built without support for non-English
    // locales which will make resolvedOptions inaccurate
    //
    // https://nodejs.org/api/intl.html#detecting-internationalization-support
    const january = new Date(9e8);
    const spanish = new Intl.DateTimeFormat('es', { month: 'long' });
    if (spanish.format(january) === 'enero') {
      const options = Intl.DateTimeFormat().resolvedOptions();

      return {
        locale: options.locale,
        timezone: options.timeZone,
      };
    }
  } catch {
    //
  }

  return;
}

/**
 * Get app context information from process
 */
export function getAppContext(): AppContext {
  const app_memory = process.memoryUsage().rss;
  // oxlint-disable-next-line sdk/no-unsafe-random-apis
  const app_start_time = new Date(Date.now() - process.uptime() * 1000).toISOString();
  // https://nodejs.org/api/process.html#processavailablememory
  const appContext: AppContext = { app_start_time, app_memory };

  if (typeof process.availableMemory === 'function') {
    const freeMemory = process.availableMemory();
    if (freeMemory != null) {
      appContext.free_memory = freeMemory;
    }
  }

  return appContext;
}

/**
 * Gets device information from os
 */
export function getDeviceContext(deviceOpt: DeviceContextOptions | true): DeviceContext {
  const device: DeviceContext = {};

  // Sometimes os.uptime() throws due to lacking permissions: https://github.com/getsentry/sentry-javascript/issues/8202
  let uptime;
  try {
    uptime = os.uptime();
  } catch {
    // noop
  }

  // os.uptime or its return value seem to be undefined in certain environments (e.g. Azure functions).
  // Hence, we only set boot time, if we get a valid uptime value.
  // @see https://github.com/getsentry/sentry-javascript/issues/5856
  if (typeof uptime === 'number') {
    // oxlint-disable-next-line sdk/no-unsafe-random-apis
    device.boot_time = new Date(Date.now() - uptime * 1000).toISOString();
  }

  device.arch = os.arch();

  if (deviceOpt === true || deviceOpt.memory) {
    device.memory_size = os.totalmem();
    device.free_memory = os.freemem();
  }

  if (deviceOpt === true || deviceOpt.cpu) {
    const cpuInfo = os.cpus() as os.CpuInfo[] | undefined;
    const firstCpu = cpuInfo?.[0];
    if (firstCpu) {
      device.processor_count = cpuInfo.length;
      device.cpu_description = firstCpu.model;
      device.processor_frequency = firstCpu.speed;
    }
  }

  return device;
}

/** Mapping of Node's platform names to actual OS names. */
const PLATFORM_NAMES: { [platform: string]: string } = {
  aix: 'IBM AIX',
  freebsd: 'FreeBSD',
  openbsd: 'OpenBSD',
  sunos: 'SunOS',
  win32: 'Windows',
  ohos: 'OpenHarmony',
  android: 'Android',
};

/** Linux version file to check for a distribution. */
interface DistroFile {
  /** The file name, located in `/etc`. */
  name: string;
  /** Potential distributions to check. */
  distros: [string, ...string[]];
}

/** Mapping of linux release files located in /etc to distributions. */
const LINUX_DISTROS: DistroFile[] = [
  { name: 'fedora-release', distros: ['Fedora'] },
  { name: 'redhat-release', distros: ['Red Hat Linux', 'Centos'] },
  { name: 'redhat_version', distros: ['Red Hat Linux'] },
  { name: 'SuSE-release', distros: ['SUSE Linux'] },
  { name: 'lsb-release', distros: ['Ubuntu Linux', 'Arch Linux'] },
  { name: 'debian_version', distros: ['Debian'] },
  { name: 'debian_release', distros: ['Debian'] },
  { name: 'arch-release', distros: ['Arch Linux'] },
  { name: 'gentoo-release', distros: ['Gentoo Linux'] },
  { name: 'novell-release', distros: ['SUSE Linux'] },
  { name: 'alpine-release', distros: ['Alpine Linux'] },
];

/** Functions to extract the OS version from Linux release files. */
const LINUX_VERSIONS: {
  [identifier: string]: (content: string) => string | undefined;
} = {
  alpine: content => content,
  arch: content => matchFirst(/distrib_release=(.*)/, content),
  centos: content => matchFirst(/release ([^ ]+)/, content),
  debian: content => content,
  fedora: content => matchFirst(/release (..)/, content),
  mint: content => matchFirst(/distrib_release=(.*)/, content),
  red: content => matchFirst(/release ([^ ]+)/, content),
  suse: content => matchFirst(/VERSION = (.*)\n/, content),
  ubuntu: content => matchFirst(/distrib_release=(.*)/, content),
};

/**
 * Executes a regular expression with one capture group.
 *
 * @param regex A regular expression to execute.
 * @param text Content to execute the RegEx on.
 * @returns The captured string if matched; otherwise undefined.
 */
function matchFirst(regex: RegExp, text: string): string | undefined {
  const match = regex.exec(text);
  return match ? match[1] : undefined;
}

/** Loads the macOS operating system context. */
async function getDarwinInfo(): Promise<OsContext> {
  // Default values that will be used in case no operating system information
  // can be loaded. The default version is computed via heuristics from the
  // kernel version, but the build ID is missing.
  const darwinInfo: OsContext = {
    kernel_version: os.release(),
    name: 'Mac OS X',
    version: `10.${Number(os.release().split('.')[0]) - 4}`,
  };

  try {
    // We try to load the actual macOS version by executing the `sw_vers` tool.
    // This tool should be available on every standard macOS installation. In
    // case this fails, we stick with the values computed above.

    const output = await new Promise<string>((resolve, reject) => {
      execFile('/usr/bin/sw_vers', (error: Error | null, stdout: string) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(stdout);
      });
    });

    darwinInfo.name = matchFirst(/^ProductName:\s+(.*)$/m, output);
    darwinInfo.version = matchFirst(/^ProductVersion:\s+(.*)$/m, output);
    darwinInfo.build = matchFirst(/^BuildVersion:\s+(.*)$/m, output);
  } catch {
    // ignore
  }

  return darwinInfo;
}

/** Returns a distribution identifier to look up version callbacks. */
function getLinuxDistroId(name: string): string {
  return (name.split(' ') as [string])[0].toLowerCase();
}

/** Loads the Linux operating system context. */
async function getLinuxInfo(): Promise<OsContext> {
  // By default, we cannot assume anything about the distribution or Linux
  // version. `os.release()` returns the kernel version and we assume a generic
  // "Linux" name, which will be replaced down below.
  const linuxInfo: OsContext = {
    kernel_version: os.release(),
    name: 'Linux',
  };

  try {
    // We start guessing the distribution by listing files in the /etc
    // directory. This is were most Linux distributions (except Knoppix) store
    // release files with certain distribution-dependent meta data. We search
    // for exactly one known file defined in `LINUX_DISTROS` and exit if none
    // are found. In case there are more than one file, we just stick with the
    // first one.
    const etcFiles = await readDirAsync('/etc');
    const distroFile = LINUX_DISTROS.find(file => etcFiles.includes(file.name));
    if (!distroFile) {
      return linuxInfo;
    }

    // Once that file is known, load its contents. To make searching in those
    // files easier, we lowercase the file contents. Since these files are
    // usually quite small, this should not allocate too much memory and we only
    // hold on to it for a very short amount of time.
    const distroPath = join('/etc', distroFile.name);
    const contents = (await readFileAsync(distroPath, { encoding: 'utf-8' })).toLowerCase();

    // Some Linux distributions store their release information in the same file
    // (e.g. RHEL and Centos). In those cases, we scan the file for an
    // identifier, that basically consists of the first word of the linux
    // distribution name (e.g. "red" for Red Hat). In case there is no match, we
    // just assume the first distribution in our list.
    const { distros } = distroFile;
    linuxInfo.name = distros.find(d => contents.indexOf(getLinuxDistroId(d)) >= 0) || distros[0];

    // Based on the found distribution, we can now compute the actual version
    // number. This is different for every distribution, so several strategies
    // are computed in `LINUX_VERSIONS`.
    const id = getLinuxDistroId(linuxInfo.name);
    linuxInfo.version = LINUX_VERSIONS[id]?.(contents);
  } catch {
    // ignore
  }

  return linuxInfo;
}

/**
 * Grabs some information about hosting provider based on best effort.
 */
function getCloudResourceContext(): CloudResourceContext | undefined {
  if (process.env.VERCEL) {
    // https://vercel.com/docs/concepts/projects/environment-variables/system-environment-variables#system-environment-variables
    return {
      [CLOUD_PROVIDER]: 'vercel',
      [CLOUD_REGION]: process.env.VERCEL_REGION,
    };
  } else if (process.env.AWS_REGION) {
    // https://docs.aws.amazon.com/lambda/latest/dg/configuration-envvars.html
    const executionEnv = process.env.AWS_EXECUTION_ENV;
    return {
      [CLOUD_PROVIDER]: 'aws',
      [CLOUD_REGION]: process.env.AWS_REGION,
      [CLOUD_PLATFORM]: executionEnv?.startsWith('AWS_Lambda') ? 'aws_lambda' : executionEnv,
    };
  } else if (process.env.GCP_PROJECT) {
    // https://cloud.google.com/composer/docs/how-to/managing/environment-variables#reserved_variables
    return {
      [CLOUD_PROVIDER]: 'gcp',
    };
  } else if (process.env.ALIYUN_REGION_ID) {
    // TODO: find where I found these environment variables - at least gc.github.com returns something
    return {
      [CLOUD_PROVIDER]: 'alibaba_cloud',
      [CLOUD_REGION]: process.env.ALIYUN_REGION_ID,
    };
  } else if (process.env.WEBSITE_SITE_NAME && process.env.REGION_NAME) {
    // https://learn.microsoft.com/en-us/azure/app-service/reference-app-settings?tabs=kudu%2Cdotnet#app-environment
    return {
      [CLOUD_PROVIDER]: 'azure',
      [CLOUD_REGION]: process.env.REGION_NAME,
    };
  } else if (process.env.IBM_CLOUD_REGION) {
    // TODO: find where I found these environment variables - at least gc.github.com returns something
    return {
      [CLOUD_PROVIDER]: 'ibm_cloud',
      [CLOUD_REGION]: process.env.IBM_CLOUD_REGION,
    };
  } else if (process.env.TENCENTCLOUD_REGION) {
    // https://www.tencentcloud.com/document/product/583/32748
    return {
      [CLOUD_PROVIDER]: 'tencent_cloud',
      [CLOUD_REGION]: process.env.TENCENTCLOUD_REGION,
      [CLOUD_ACCOUNT_ID]: process.env.TENCENTCLOUD_APPID,
      [CLOUD_AVAILABILITY_ZONE]: process.env.TENCENTCLOUD_ZONE,
    };
  } else if (process.env.NETLIFY) {
    // https://docs.netlify.com/configure-builds/environment-variables/#read-only-variables
    return {
      [CLOUD_PROVIDER]: 'netlify',
    };
  } else if (process.env.FLY_REGION) {
    // https://fly.io/docs/reference/runtime-environment/
    return {
      [CLOUD_PROVIDER]: 'fly.io',
      [CLOUD_REGION]: process.env.FLY_REGION,
    };
  } else if (process.env.DYNO) {
    // https://devcenter.heroku.com/articles/dynos#local-environment-variables
    return {
      [CLOUD_PROVIDER]: 'heroku',
    };
  } else {
    return undefined;
  }
}
