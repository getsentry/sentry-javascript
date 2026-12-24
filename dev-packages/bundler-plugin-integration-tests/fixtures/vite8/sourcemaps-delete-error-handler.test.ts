import { expect } from "vitest";
import { test } from "./utils";

test(import.meta.url, ({ runBundler, readOutputFiles }) => {
  runBundler();
  const files = readOutputFiles();

  expect(Object.keys(files).filter((file) => file.endsWith(".map"))).toEqual([]);
  expect(files["error-handler.log"]).toBe(
    "Could not prepare out/sourcemaps-delete-error-handler/shared-module.js for upload (invalid-source-map), so it is not uploaded and its source map was removed from the build output (out/sourcemaps-delete-error-handler/shared-module.js.map).\n"
  );
});
