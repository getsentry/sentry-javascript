import { expect } from "vitest";
import { test } from "./utils";

test(import.meta.url, ({ runBundler, readOutputFiles, runFileInNode }) => {
  runBundler();
  expect(readOutputFiles()).toMatchInlineSnapshot(`
    {
      "basic.js": "(() => {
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

      // src/basic.js
      console.log("hello world");

      // src/basic.js?sentryDebugIdProxy=true
      var basic_default = void 0;
    })();
    ",
      "sentry-cli-mock.json": "["release","create","CURRENT_SHA","--project","fake-project"],
    ["release","set-commits","CURRENT_SHA"],
    ["release","finalize","CURRENT_SHA"],
    ["sourcemap","upload","-p","fake-project","--release","CURRENT_SHA","sentry-bundler-plugin-upload-path"],
    ",
    }
  `);

  const output = runFileInNode("basic.js");
  expect(output).toBe("hello world\n");
});
