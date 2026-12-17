import { sentryVitePlugin } from "@sentry/bundler-plugins/vite";
import { defineConfig } from "vite";

// One config builds the client and the server, like `createBuilder` does in frameworks.
export default defineConfig({
  builder: {},
  build: { minify: false },
  environments: {
    client: {
      build: {
        outDir: "out/exclude-client-tracing-app/client",
        rollupOptions: { input: "src/exclude-tracing.js", output: { entryFileNames: "[name].js" } },
      },
    },
    ssr: {
      build: {
        outDir: "out/exclude-client-tracing-app/server",
        ssr: "src/exclude-tracing.js",
        rollupOptions: { output: { entryFileNames: "[name].js" } },
      },
    },
  },
  plugins: [
    sentryVitePlugin({
      telemetry: false,
      bundleSizeOptimizations: { excludeTracing: { client: true } },
    }),
  ],
});
