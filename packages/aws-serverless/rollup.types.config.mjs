import { makeBaseNPMConfig } from '@sentry-internal/rollup-utils';
import { defineConfig } from 'rolldown';
import { dts } from 'rolldown-plugin-dts';

const { external } = makeBaseNPMConfig();

export default defineConfig({
  input: {
    index: 'build/types/index.d.ts',
    'bundler-plugin/esbuild': 'build/types/bundler-plugin/esbuild.d.ts',
  },
  external: id => id === 'aws-lambda' || id === 'esbuild' || external(id),
  // tsc already emitted and checked the declarations. Only bundle them here.
  plugins: [dts({ dtsOnly: true, generator: 'oxc', sourcemap: false })],
  output: { dir: 'build/npm/types', format: 'esm', cleanDir: true },
});
