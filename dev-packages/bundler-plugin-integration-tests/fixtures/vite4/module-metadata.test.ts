import { expect } from "vitest";
import { test } from "./utils";

test(import.meta.url, ({ runBundler, readOutputFiles, runFileInNode }) => {
  runBundler();
  expect(readOutputFiles()).toMatchInlineSnapshot(`
    {
      "basic.js": "!function() {
      try {
        var e = "undefined" != typeof globalThis ? globalThis : self, r = e.Error, l = r.stackTraceLimit;
        try {
          l > 1 && (r.stackTraceLimit = 1);
        } catch (e2) {
        }
        try {
          e.SENTRY_RELEASE = { id: "CURRENT_SHA" };
          e._sentryModuleMetadata = e._sentryModuleMetadata || {}, e._sentryModuleMetadata[new e.Error().stack] = function(e2) {
            for (var n2 = 1; n2 < arguments.length; n2++) {
              var a = arguments[n2];
              if (null != a)
                for (var t in a)
                  a.hasOwnProperty(t) && (e2[t] = a[t]);
            }
            return e2;
          }({}, e._sentryModuleMetadata[new e.Error().stack], { "something": "value", "another": 999 });
          var n = new e.Error().stack;
          n && (e._sentryDebugIds = e._sentryDebugIds || {}, e._sentryDebugIds[n] = "00000000-0000-0000-0000-000000000000", e._sentryDebugIdIdentifier = "sentry-dbid-00000000-0000-0000-0000-000000000000");
        } finally {
          l > 1 && (r.stackTraceLimit = l);
        }
      } catch (e2) {
      }
    }();
    console.log("hello world");
    ",
    }
  `);

  const output = runFileInNode("basic.js");
  expect(output).toBe("hello world\n");
});
