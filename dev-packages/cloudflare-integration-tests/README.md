# Cloudflare Integration Tests

Each suite in `suites/` builds a Worker with Vite, starts it, and checks the envelopes that it sends.

```bash
pnpm test             # both setups
pnpm test:cf          # `cloudflare.config.ts` and `@cloudflare/vite-plugin` v2
pnpm test:wrangler    # `wrangler.jsonc` and `@cloudflare/vite-plugin` v1
pnpm test suites/kv   # one suite
DEBUG=1 pnpm test suites/kv
```

The `wrangler` setup is pinned to the oldest wrangler and plugin versions that support our Vite version. An optional CI
job runs both setups on the latest versions.

## Add a suite

A suite needs only an `index.ts` and a `test.ts`. It then runs on both setups with shared configs, which set the DSN and
`tracesSampleRate: 1`, and use the folder name as the Worker name. Add a file only when the suite needs it:

| File                   | When                                              | Effect                                        |
| ---------------------- | ------------------------------------------------- | --------------------------------------------- |
| `instrument.server.ts` | Other SDK options                                 | Replaces the default options                  |
| `cloudflare.config.ts` | Bindings, triggers, or another compatibility date | Runs only on `cf`                             |
| `wrangler.jsonc`       | The same config for plugin v1                     | Runs on `wrangler` too                        |
| `vite.config.mts`      | Other plugin options, or more than one Worker     | Runs only on `cf`, set `inspectorPort: false` |

Plugin v1 cannot read `cloudflare.config.ts`, and v2 cannot read `wrangler.jsonc`. Add a `wrangler.jsonc` when the
behavior can depend on the runtime version, for example for a new binding. Do not add one to a suite with a
`vite.config.mts`, because that config imports plugin v2. Suites that need their own Vite config on v1 are in
`suites/vite-plugin-v1`.

When a test needs a feature that the old runtime does not have, skip it with
`it.skipIf(inject('setup') === 'wrangler')`, or add the suite to `CF_ONLY_SUITES` in `vite.config.mts`.
