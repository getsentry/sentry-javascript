import { WorkerEntrypoint } from 'cloudflare:workers';

export default class extends WorkerEntrypoint {
  async email(_message: ForwardableEmailMessage): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
