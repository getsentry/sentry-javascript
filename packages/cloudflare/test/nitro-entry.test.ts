import { afterEach, describe, expect, it, vi } from 'vitest';
import { wrapNitroCloudflareEntryWithSentry, wrapNitroDurableObjectWithSentry } from '../src/nitro-entry';

const cloudflareWorkers = vi.hoisted(() => {
  let currentEnv: unknown;

  return {
    withEnv: <T>(env: unknown, callback: () => T): T => {
      const previousEnv = currentEnv;
      currentEnv = env;
      try {
        return callback();
      } finally {
        currentEnv = previousEnv;
      }
    },
    getEnv: (): unknown => currentEnv,
    // Like the `env` of workerd, it reads from the value of `withEnv`.
    env: new Proxy({}, { get: (_target, prop) => (currentEnv as Record<PropertyKey, unknown> | undefined)?.[prop] }),
  };
});

vi.mock('cloudflare:workers', () => ({ withEnv: cloudflareWorkers.withEnv }));

vi.mock('../src/withSentry', () => ({
  withSentry: (_optionsCallback: unknown, handler: unknown) => handler,
}));

vi.mock('../src/durableobject', () => ({
  instrumentDurableObjectWithSentry: (_optionsCallback: unknown, DurableObjectClass: unknown) => DurableObjectClass,
}));

type WrappedHandler = Record<string, (event: unknown, env: unknown, context: unknown) => unknown>;

describe('wrapNitroCloudflareEntryWithSentry', () => {
  it('runs each handler with the `env` it gets as the `env` of `cloudflare:workers`', () => {
    const handler = { fetch: () => cloudflareWorkers.getEnv(), queue: () => cloudflareWorkers.getEnv() };
    const env = { DB: 'instrumented D1 binding' };

    const wrapped = wrapNitroCloudflareEntryWithSentry(() => ({}), handler) as unknown as WrappedHandler;

    expect(wrapped.fetch?.({}, env, {})).toBe(env);
    expect(wrapped.queue?.({ messages: [] }, env, {})).toBe(env);
    expect(cloudflareWorkers.getEnv()).toBeUndefined();
  });

  it('lets a handler read a binding when it is called with the `env` of `cloudflare:workers`', () => {
    const handler = { fetch: (_event: unknown, env: { DB: string }) => env.DB };
    // `withSentry` passes a proxy of the `env` that the handler gets.
    const instrumentedWorkersEnv = new Proxy(cloudflareWorkers.env, {});

    const wrapped = wrapNitroCloudflareEntryWithSentry(() => ({}), handler) as unknown as WrappedHandler;

    expect(cloudflareWorkers.withEnv({ DB: 'D1 binding' }, () => wrapped.fetch?.({}, instrumentedWorkersEnv, {}))).toBe(
      'D1 binding',
    );
  });
});

describe('wrapNitroDurableObjectWithSentry', () => {
  class NitroDurableObject {
    public constructor(
      _state: unknown,
      public env: unknown,
    ) {}

    public fetch(): unknown {
      return cloudflareWorkers.getEnv();
    }
  }

  it('runs each method with `this.env` as the `env` of `cloudflare:workers` and keeps its name', () => {
    const env = { DB: 'instrumented D1 binding' };

    const DurableObjectClass = wrapNitroDurableObjectWithSentry(() => ({}), NitroDurableObject) as new (
      state: unknown,
      env: unknown,
    ) => NitroDurableObject;
    const durableObject = new DurableObjectClass({}, env);

    expect(durableObject).toBeInstanceOf(NitroDurableObject);
    expect(durableObject.fetch()).toBe(env);
    expect(durableObject.fetch.name).toBe('fetch');
  });
});

describe('without `withEnv` in `cloudflare:workers`', () => {
  afterEach(() => {
    vi.doUnmock('cloudflare:workers');
  });

  it('calls the handlers directly', async () => {
    vi.resetModules();
    vi.doMock('cloudflare:workers', () => ({ withEnv: undefined }));
    const { wrapNitroCloudflareEntryWithSentry: wrapWithoutWithEnv } = await import('../src/nitro-entry');
    const env = { DB: 'D1 binding' };

    const wrapped = wrapWithoutWithEnv(() => ({}), {
      fetch: (_request: unknown, handlerEnv: unknown) => handlerEnv,
    }) as unknown as WrappedHandler;

    expect(wrapped.fetch?.({}, env, {})).toBe(env);
  });
});
