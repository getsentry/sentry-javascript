import type { NitroLike } from './module';

export interface SentryNitroInstance {
  // Nitro deep-clones its config, and with it the instances in `modules`, so they are told apart by this id.
  id: symbol;
  installedBy: 'module' | 'vite';
  cloudflare: boolean;
}

// `Symbol.for`, so that instances from different copies of the SDK recognize each other.
export const SENTRY_NITRO_INSTANCE = Symbol.for('sentry.nitro.instance');

function getInstance(mod: unknown): SentryNitroInstance | undefined {
  if (!mod || (typeof mod !== 'object' && typeof mod !== 'function')) {
    return undefined;
  }
  return (mod as { [SENTRY_NITRO_INSTANCE]?: SentryNitroInstance })[SENTRY_NITRO_INSTANCE];
}

/**
 * The instance that sets Sentry up for this Nitro app: the one a Vite plugin installed, otherwise the first one in
 * `modules`. Nitro's Vite plugin appends the `nitro` module of each Vite plugin to `modules` before Nitro installs
 * any, so every instance sees all of them. Options are never merged. In a Cloudflare Worker, the instance of
 * `sentryCloudflareVitePlugin` comes first, and elsewhere it does not count.
 */
export function getActiveInstance(nitro: NitroLike, self: SentryNitroInstance): SentryNitroInstance {
  const isWorkerBuild = isNitroCloudflareWorkerBuild(nitro);
  const instances = (nitro.options.modules ?? [])
    .map(getInstance)
    .filter(instance => instance !== undefined)
    .filter(instance => !instance.cloudflare || isWorkerBuild);
  if (!instances.some(instance => instance.id === self.id)) {
    instances.push(self);
  }
  return (
    instances.find(instance => instance.cloudflare) ??
    instances.find(instance => instance.installedBy === 'vite') ??
    instances[0] ??
    self
  );
}

/** Whether Nitro builds a Cloudflare Worker for production. Pages, the dev server and the prerenderer are not. */
export function isNitroCloudflareWorkerBuild({ options: { dev, preset } }: NitroLike): boolean {
  return !dev && /^cloudflare[-_](module|durable)$/.test(preset ?? '');
}

export function duplicateInstanceWarning(active: SentryNitroInstance, self: SentryNitroInstance): string {
  const activeName = active.cloudflare
    ? '`sentryCloudflareVitePlugin`'
    : active.installedBy === 'vite'
      ? '`sentryVitePlugin`'
      : 'the first `sentryNitro()` in `modules`';
  const removeHint =
    active.installedBy === 'vite' && self.installedBy === 'module'
      ? ' Remove `sentryNitro()` from `modules` in your Nitro config.'
      : '';
  return `[Sentry] Sentry is set up more than once in this Nitro app. Only ${activeName} sets it up, with its own options; this instance does nothing.${removeHint}`;
}
