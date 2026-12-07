import {
  APP_START_TIME,
  DEVICE_ARCHS,
  DEVICE_PROCESSOR_COUNT,
  OS_NAME,
  OS_VERSION,
  PROCESS_RUNTIME_ENGINE_NAME,
  PROCESS_RUNTIME_ENGINE_VERSION,
} from '@sentry/conventions/attributes';
import type { IntegrationFn, DefinedIntegration } from '@sentry/core';
import { safeSetSpanJSONAttributes } from '@sentry/core';

const INTEGRATION_NAME = 'DenoContext' as const;

function getOSName(): string {
  switch (Deno.build.os) {
    case 'darwin':
      return 'macOS';
    case 'linux':
      return 'Linux';
    case 'windows':
      return 'Windows';
    default:
      return Deno.build.os;
  }
}

async function getOSRelease(): Promise<string | undefined> {
  return (await Deno.permissions.query({ name: 'sys', kind: 'osRelease' })).state === 'granted'
    ? Deno.osRelease()
    : undefined;
}

const _denoContextIntegration = (() => {
  const appStartTime = new Date(Date.now() - performance.now()).toISOString();
  const osName = getOSName();
  const arch = Deno.build.arch;
  // eslint-disable-next-line no-restricted-globals
  const processorCount = navigator.hardwareConcurrency;
  const v8Version = Deno.version.v8;
  const tsVersion = Deno.version.typescript;

  const cachedContext = {
    app: { app_start_time: appStartTime },
    device: { arch, processor_count: processorCount },
    os: { name: osName } as { name: string; version?: string },
    v8: { name: 'v8', version: v8Version },
    typescript: { name: 'TypeScript', version: tsVersion },
  };

  const cachedSpanAttributes: Record<string, unknown> = {
    [APP_START_TIME]: appStartTime,
    // Convention uses 'device.archs' (string[]), but array attributes are not yet serialized.
    // Once array serialization lands, this will start appearing on spans automatically.
    [DEVICE_ARCHS]: [arch],
    [DEVICE_PROCESSOR_COUNT]: processorCount,
    [OS_NAME]: osName,
    [PROCESS_RUNTIME_ENGINE_NAME]: 'v8',
    [PROCESS_RUNTIME_ENGINE_VERSION]: v8Version,
  };

  getOSRelease()
    .then(release => {
      cachedContext.os.version = release;
      cachedSpanAttributes[OS_VERSION] = release;
    })
    .catch(() => {
      // Ignore - os.version will be undefined
    });

  return {
    name: INTEGRATION_NAME,
    processEvent(event) {
      event.contexts = {
        ...cachedContext,
        ...event.contexts,
      };
      return event;
    },
    processSegmentSpan(span) {
      safeSetSpanJSONAttributes(span, cachedSpanAttributes);
    },
  };
}) satisfies IntegrationFn;

/**
 * Adds Deno related context to events. This includes contexts about app, device, os, v8, and TypeScript.
 *
 * Enabled by default in the Deno SDK.
 *
 * ```js
 * Sentry.init({
 *   integrations: [
 *     Sentry.denoContextIntegration(),
 *   ],
 * })
 * ```
 */
export const denoContextIntegration: DefinedIntegration<typeof _denoContextIntegration> = _denoContextIntegration;
