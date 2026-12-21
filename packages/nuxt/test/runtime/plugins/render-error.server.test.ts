import type { Client } from '@sentry/core';
import type { isNuxtError as nuxtIsNuxtError, NuxtApp, NuxtSSRContext } from 'nuxt/app';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import renderErrorPlugin from '../../../src/runtime/plugins/render-error.server';

const captureException = vi.hoisted(() => vi.fn());
const getClient = vi.hoisted(() => vi.fn<() => Client | undefined>());

vi.mock(import('@sentry/core'), async importOriginal => {
  const mod = await importOriginal();
  return {
    ...mod,
    captureException: captureException as typeof mod.captureException,
    getClient: getClient as typeof mod.getClient,
  };
});

vi.mock(import('nuxt/app'), () => ({
  defineNuxtPlugin: vi.fn(plugin => plugin),
  isNuxtError: vi.fn(
    (error: unknown) => typeof error === 'object' && error !== null && '__nuxt_error' in error,
  ) as unknown as typeof nuxtIsNuxtError,
}));

type RenderedHook = (context: { ssrContext?: Partial<NuxtSSRContext> }) => void;

/** Pass `cause` for an error that Nuxt wraps, and leave it out for one that the app creates with `createError`. */
function createNuxtError(message: string, statusCode: number, cause?: Error): Error {
  return Object.assign(new Error(message), { cause, statusCode, unhandled: !!cause, __nuxt_error: true });
}

function renderWith(error: Error | undefined, { isErrorPage = false } = {}): void {
  const hooks = new Map<string, RenderedHook>();
  const nuxtApp = { hook: (name: string, hook: RenderedHook) => hooks.set(name, hook) } as unknown as NuxtApp;
  (renderErrorPlugin as unknown as (nuxtApp: NuxtApp) => void)(nuxtApp);

  const renderedHook = hooks.get('app:rendered');
  expect(renderedHook).toBeDefined();
  renderedHook?.({ ssrContext: { error: isErrorPage, payload: { error } as NuxtSSRContext['payload'] } });
}

describe('render error plugin', () => {
  beforeEach(() => {
    getClient.mockReturnValue({ getOptions: () => ({}) } as unknown as Client);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('captures the error of a failed render as unhandled, with the wrapper Nuxt puts in the payload', () => {
    const error = createNuxtError('Cannot read properties of undefined', 500, new TypeError('original'));

    renderWith(error);

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(error, {
      mechanism: { handled: false, type: 'auto.function.nuxt.render' },
    });
  });

  it('does not capture the render of the error page, which repeats the error of the failed render', () => {
    const error = createNuxtError('Internal Server Error', 500);

    renderWith(error, { isErrorPage: true });

    expect(captureException).not.toHaveBeenCalled();
  });

  it('does not capture a not-found error that the app throws', () => {
    renderWith(createNuxtError('Page not found: /products/42', 404));

    expect(captureException).not.toHaveBeenCalled();
  });

  it('captures a 401 from an upstream API, which Nuxt wraps with the same status', () => {
    const upstreamError = Object.assign(new Error('401 Unauthorized'), { statusCode: 401 });
    const error = createNuxtError('401 Unauthorized', 401, upstreamError);

    renderWith(error);

    expect(captureException).toHaveBeenCalledWith(error, expect.anything());
  });

  it('does not capture a render without an error', () => {
    renderWith(undefined);

    expect(captureException).not.toHaveBeenCalled();
  });

  it('does not capture when `enableNitroErrorHandler` is false', () => {
    getClient.mockReturnValue({ getOptions: () => ({ enableNitroErrorHandler: false }) } as unknown as Client);
    const error = createNuxtError('Cannot read properties of undefined', 500);

    renderWith(error);

    expect(captureException).not.toHaveBeenCalled();
  });
});
