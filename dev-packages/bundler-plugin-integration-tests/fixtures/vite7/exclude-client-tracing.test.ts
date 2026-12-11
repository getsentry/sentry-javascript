import { expect } from "vitest";
import { test } from "./utils";

test(import.meta.url, ({ runBundler, runFileInNode }) => {
  runBundler();
  runBundler({ SSR_BUILD: "1" });

  expect(runFileInNode("client/exclude-tracing.js")).toBe("tracing excluded\n");
  expect(runFileInNode("server/exclude-tracing.js")).toBe("tracing kept\n");
});
