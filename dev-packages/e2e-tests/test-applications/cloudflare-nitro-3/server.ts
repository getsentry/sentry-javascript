import { WorkerEntrypoint } from 'cloudflare:workers';

export class ServerEntryExport extends WorkerEntrypoint {}

export default {
  fetch: () => new Response('server.ts', { status: 404 }),
};
