import type { DurableObjectNamespace, DurableObjectStub } from '@cloudflare/workers-types';
import { isJSRPC } from '../utils/isBinding';
import { appendRpcMeta } from '../utils/rpcMeta';
import { instrumentFetcher } from './worker/instrumentFetcher';

// Built-in DurableObjectStub methods that are not RPC calls.
export const STUB_NON_RPC_METHODS = new Set(['fetch', 'connect', 'dup']);

// A property of a stub is also a value that is read with `await`. These methods need the property as `this`.
const RPC_PROPERTY_PROMISE_METHODS = new Set<string | symbol>(['then', 'catch', 'finally']);

// Only the Proxy that goes into the prototype chain of a stub answers this key with `true`.
const PROTOTYPE_PROXY_KEY = '__sentry_prototype_proxy__';

/**
 * Instruments a DurableObjectNamespace binding to create spans for DO interactions.
 *
 * Wraps:
 * - `namespace.get(id)` / `namespace.getByName(name)` with a span + instruments returned stub
 * - `namespace.jurisdiction(name)` by instrumenting the returned namespace the same way
 * - `namespace.idFromName(name)` / `namespace.idFromString(id)` / `namespace.newUniqueId()` with breadcrumbs
 *
 * @param namespace - The DurableObjectNamespace to instrument
 * @param propagateRpcTrace - Whether RPC method calls on the returned stubs carry trace context
 */
export function instrumentDurableObjectNamespace(
  namespace: DurableObjectNamespace,
  propagateRpcTrace = false,
): DurableObjectNamespace {
  return new Proxy(namespace, {
    get(target, prop, _receiver) {
      const value = Reflect.get(target, prop) as unknown;

      if (typeof value !== 'function') {
        return value;
      }

      if (prop === 'get' || prop === 'getByName') {
        return function (this: unknown, ...args: unknown[]) {
          return instrumentDurableObjectStub(() => Reflect.apply(value, target, args), propagateRpcTrace);
        };
      }

      if (prop === 'jurisdiction') {
        return function (this: unknown, ...args: unknown[]) {
          const subnamespace = Reflect.apply(value, target, args);

          return instrumentDurableObjectNamespace(subnamespace, propagateRpcTrace);
        };
      }

      return value.bind(target);
    },
  });
}

/**
 * Instruments a DurableObjectStub to create spans for outgoing fetch calls
 * and propagate trace context across RPC calls.
 *
 * @param getStub - Gets a new DurableObjectStub from the namespace
 * @param propagateRpcTrace - Whether RPC method calls carry trace context
 */
function instrumentDurableObjectStub(getStub: () => DurableObjectStub, propagateRpcTrace: boolean): DurableObjectStub {
  const stub = getStub();
  // Outside workerd (e.g. a test harness), `get()` can return the Durable Object instance itself.
  // Its methods must run with the instance as `this`, or `#private` fields throw.
  const isRpcStub = isJSRPC(stub);

  // workerd rejects a Proxy where it expects a stub, such as an RPC argument. Without RPC propagation
  // only `fetch` needs instrumentation, so we replace it on the stub. `get()` returns a new stub each time.
  if (isRpcStub && !propagateRpcTrace) {
    const fetch = Reflect.get(stub, 'fetch');
    Object.defineProperty(stub, 'fetch', {
      value: instrumentFetcher((...args) => Reflect.apply(fetch, stub, args)),
      configurable: true,
      writable: true,
    });
    return stub;
  }

  const handler: ProxyHandler<DurableObjectStub> = {
    get(_target, prop) {
      if (prop === PROTOTYPE_PROXY_KEY) {
        return true;
      }

      const value = Reflect.get(stub, prop);

      if (prop === 'fetch' && typeof value === 'function') {
        return instrumentFetcher((...args) => Reflect.apply(value, stub, args));
      }

      if (prop === 'connect' && typeof value === 'function') {
        return (...args: unknown[]) => Reflect.apply(value, stub, args);
      }

      if (
        propagateRpcTrace &&
        typeof value === 'function' &&
        typeof prop === 'string' &&
        !STUB_NON_RPC_METHODS.has(prop)
      ) {
        return new Proxy(value, {
          apply: (method, _thisArg, args) => Reflect.apply(method, stub, appendRpcMeta(args)),
          get: (property, key) => {
            const member: unknown = Reflect.get(property, key);
            return RPC_PROPERTY_PROMISE_METHODS.has(key) && typeof member === 'function'
              ? member.bind(property)
              : member;
          },
        });
      }

      if (!isRpcStub && typeof value === 'function') {
        return (...args: unknown[]) => Reflect.apply(value, stub, args);
      }

      return value;
    },
  };

  if (isRpcStub) {
    // The RPC methods of a stub have no fixed names, so only a Proxy can add the trace to their calls. In the
    // prototype chain of a second stub it gets these calls, and that stub is still a real stub for workerd.
    const realStub = getStub();
    const prototype = Object.getPrototypeOf(realStub);
    Object.setPrototypeOf(realStub, new Proxy(prototype, handler));

    if (Reflect.get(realStub, PROTOTYPE_PROXY_KEY) === true) {
      return realStub;
    }

    // This stub answers each property itself, before its prototype chain (not workerd). It keeps the Proxy.
    Object.setPrototypeOf(realStub, prototype);
  }

  return new Proxy(stub, handler);
}
