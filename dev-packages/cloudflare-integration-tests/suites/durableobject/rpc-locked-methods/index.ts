import { DurableObject } from 'cloudflare:workers';

interface Env {
  TEST_DURABLE_OBJECT: DurableObjectNamespace;
}

type EchoResult = { calls: number; args: unknown[] };

// The shape of the classes that Void's `defineDurableState()` makes: each RPC method is a property of
// the prototype that is neither writable nor configurable, and it uses private state.
export class TestDurableObject extends DurableObject<Env> {
  #calls = 0;

  static {
    Object.defineProperty(this.prototype, 'echo', {
      enumerable: false,
      value(this: TestDurableObject, ...args: unknown[]): EchoResult {
        return { calls: ++this.#calls, args };
      },
    });
  }
}

export default {
  async fetch(_request, env) {
    const stub = env.TEST_DURABLE_OBJECT.get(env.TEST_DURABLE_OBJECT.idFromName('test')) as unknown as {
      echo(...args: unknown[]): Promise<EchoResult>;
    };

    return Response.json(await stub.echo('a'));
  },
} satisfies ExportedHandler<Env>;
