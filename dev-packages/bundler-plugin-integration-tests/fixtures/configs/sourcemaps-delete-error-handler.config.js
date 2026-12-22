import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export const sentryConfig = {
  telemetry: false,
  authToken: "fake-auth",
  org: "fake-org",
  project: "fake-project",
  sourcemaps: { delete: true },
  errorHandler: (error) => {
    mkdirSync(process.env.SENTRY_TEST_OUT_DIR, { recursive: true });
    appendFileSync(join(process.env.SENTRY_TEST_OUT_DIR, "error-handler.log"), `${error.message}\n`);
  },
};

export const breakSourceMapPlugin = {
  name: "break-source-map",
  generateBundle(_options, bundle) {
    for (const output of Object.values(bundle)) {
      if (output.type === "asset" && output.fileName.endsWith(".map")) {
        output.source = "{broken";
      }
    }
  },
};
