import { expect } from "vitest";
import { test } from "./utils";

test(import.meta.url, ({ readOutputFiles, runBundler, runFileInNode }) => {
  runBundler();
  expect(readOutputFiles()).toMatchInlineSnapshot(`
    {
      "index.js": "(() => {
      // src/inject.ts
      var process = {
        env: {
          FOO: "some-injected-value"
        }
      };

      // _sentry-injection-stub
      !(function() {
        try {
          var e = "undefined" != typeof globalThis ? globalThis : self, r = e.Error, l = r.stackTraceLimit;
          try {
            l > 1 && (r.stackTraceLimit = 1);
          } catch (e2) {
          }
          try {
            e.SENTRY_RELEASE = { id: "CURRENT_SHA" };
          } finally {
            l > 1 && (r.stackTraceLimit = l);
          }
        } catch (e2) {
        }
      })();

      // sentry-debug-id-stub:_sentry-debug-id-injection-stub?sentry-module-id=00000000-0000-0000-0000-000000000000
      !(function() {
        try {
          var e = "undefined" != typeof globalThis ? globalThis : self, r = e.Error, l = r.stackTraceLimit;
          try {
            l > 1 && (r.stackTraceLimit = 1);
          } catch (e2) {
          }
          try {
            var n = new e.Error().stack;
            n && (e._sentryDebugIds = e._sentryDebugIds || {}, e._sentryDebugIds[n] = "00000000-0000-0000-0000-000000000000", e._sentryDebugIdIdentifier = "sentry-dbid-00000000-0000-0000-0000-000000000000");
          } finally {
            l > 1 && (r.stackTraceLimit = l);
          }
        } catch (e2) {
        }
      })();

      // src/inject-compat-index.ts
      console.log(process.env["FOO"]);

      // src/inject-compat-index.ts?sentryDebugIdProxy=true
      var inject_compat_index_default = void 0;
    })();
    ",
    }
  `);

  const output = runFileInNode("index.js");
  expect(output).toMatchInlineSnapshot(`
    "some-injected-value
    "
  `);
});
