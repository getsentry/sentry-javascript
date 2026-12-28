import { env } from 'cloudflare:workers';
import { defineHandler } from 'nitro/h3';

type Env = { NITRO_DO: { getByName(name: string): { fetch(url: string): Promise<Response> } } };

export default defineHandler(async () => {
  const response = await (env as Env).NITRO_DO.getByName('test').fetch('http://localhost/api/users/durable');
  return response.json();
});
