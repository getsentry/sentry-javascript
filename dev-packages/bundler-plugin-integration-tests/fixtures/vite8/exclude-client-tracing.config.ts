import { sentryVitePlugin } from "@sentry/bundler-plugins/vite";
import { defineConfig } from "vite";

const ssr = !!process.env["SSR_BUILD"];

export default defineConfig({
  build: {
    minify: false,
    rollupOptions: {
      input: "src/exclude-tracing.js",
      output: {
        dir: `out/exclude-client-tracing/${ssr ? "server" : "client"}`,
        entryFileNames: "[name].js",
      },
    },
  },
  plugins: [
    // Like SvelteKit, set `build.ssr` from a plugin that runs after the Sentry plugin.
    {
      name: "set-ssr",
      config: () => (ssr ? { build: { ssr: "src/exclude-tracing.js" } } : undefined),
    },
    sentryVitePlugin({
      telemetry: false,
      bundleSizeOptimizations: { excludeTracing: { client: true } },
    }),
  ],
});
