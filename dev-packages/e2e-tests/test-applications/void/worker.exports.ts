import { WorkerEntrypoint } from 'cloudflare:workers';

export class Greeting extends WorkerEntrypoint {
  hello(name: string): string {
    return `Hello, ${name}`;
  }
}
