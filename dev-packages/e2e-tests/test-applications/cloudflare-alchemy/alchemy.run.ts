import * as Cloudflare from '@alchemy.run/cloudflare';
import * as Alchemy from 'alchemy';
import * as Effect from 'effect/Effect';

export const App = Cloudflare.Website.Vite('App', {
  main: 'src/worker.ts',
  dev: { port: 8787 },
  env: {
    COUNTERS: Cloudflare.DurableObject('Counter'),
    E2E_TEST_DSN: process.env.E2E_TEST_DSN ?? '',
  },
});

export default Alchemy.Stack(
  'CloudflareAlchemyE2E',
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const app = yield* App;
    return { url: app.url };
  }),
);
