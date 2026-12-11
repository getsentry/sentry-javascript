import { sentryVitePlugin } from "@sentry/bundler-plugins/vite";
import { defineConfig } from "vite";

const ssr = !!process.env["SSR_BUILD"];

export default defineConfig({
  build: {
    minify: false,
    ssr: ssr ? "src/exclude-tracing.js" : undefined,
    rollupOptions: {
      input: "src/exclude-tracing.js",
      output: {
        dir: `out/exclude-client-tracing/${ssr ? "server" : "client"}`,
        entryFileNames: "[name].js",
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
