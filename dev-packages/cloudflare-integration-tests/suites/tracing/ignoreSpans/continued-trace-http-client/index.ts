interface Env {
  SERVER_URL: string;
}

export default {
  async fetch(_request, env, _ctx) {
    await fetch(`${env.SERVER_URL}/outgoing`);
    return Response.json({ status: 'ok' });
  },
} satisfies ExportedHandler<Env>;
