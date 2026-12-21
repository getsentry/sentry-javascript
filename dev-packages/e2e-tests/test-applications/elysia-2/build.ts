import { aot } from 'elysia/plugin/aot/bun';

const runtime = process.env.RUNTIME === 'bun' ? 'bun' : 'node';
const entry = `src/entry.${runtime}.ts`;
const result = await Bun.build({
  entrypoints: [entry],
  outdir: 'dist',
  naming: 'app.js',
  target: runtime,
  external: ['@sentry/*'],
  plugins: [aot(entry, { target: runtime, strip: true })],
});

if (!result.success) {
  throw new AggregateError(result.logs, 'Elysia AOT build failed');
}
