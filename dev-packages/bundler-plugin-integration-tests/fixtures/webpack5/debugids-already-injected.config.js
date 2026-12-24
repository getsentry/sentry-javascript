import { sentryWebpackPlugin } from "@sentry/bundler-plugins/webpack";
import { sentryConfig } from "../configs/debugids-already-injected.config.js";
import { resolve } from "node:path";

export default {
  cache: false,
  entry: "./src/basic.js",
  output: {
    path: resolve("./out/debugids-already-injected"),
    filename: "basic.js",
  },
  devtool: "source-map",
  optimization: {
    minimize: false,
  },
  mode: "production",
  // Auto-instrumentation adds a loader. Its path holds the version of the
  // plugin and is part of the hash that the debug ID comes from.
  plugins: [sentryWebpackPlugin({ ...sentryConfig, autoInstrument: false })],
};
