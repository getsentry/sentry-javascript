import { env } from 'cloudflare:workers';
import Redis from 'ioredis';

const redis = new Redis({
  host: '127.0.0.1',
  port: Number((env as { REDIS_PORT: string }).REDIS_PORT),
  lazyConnect: true,
  // workerd cancels a request that waits only for the I/O of another request. The timer prevents that.
  commandTimeout: 5_000,
});

let pendingVisits = 0;

export default {
  async fetch(request) {
    switch (new URL(request.url).pathname) {
      case '/profile':
        return Response.json({ profile: await redis.get('profile') });

      case '/visits':
        pendingVisits++;
        try {
          return Response.json({ visits: await redis.incr('visits') });
        } catch (error) {
          return Response.json({ error: (error as Error).message });
        } finally {
          pendingVisits--;
        }

      default:
        return Response.json({ pendingVisits });
    }
  },
} satisfies ExportedHandler;
