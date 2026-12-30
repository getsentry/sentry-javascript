import { expect } from "vitest";
import { test } from "./utils";

test(import.meta.url, ({ runBundler, readOutputFiles, runFileInNode }) => {
  runBundler();
  expect(readOutputFiles()).toMatchInlineSnapshot(`
    {
      "bundle-size-optimizations.js": "(() => {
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

      // src/bundle.js
      console.log(
        JSON.stringify({
          debug: false ? "a" : "b",
          trace: false ? "a" : "b",
          replayCanvas: true ? "a" : "b",
          replayIframe: true ? "a" : "b",
          replayShadowDom: true ? "a" : "b",
          replayWorker: true ? "a" : "b"
        })
      );

      // src/bundle.js?sentryDebugIdProxy=true
      var bundle_default = void 0;
    })();
    ",
    }
  `);

  const output = runFileInNode("bundle-size-optimizations.js");
  expect(output).toBe(
    '{"debug":"b","trace":"b","replayCanvas":"a","replayIframe":"a","replayShadowDom":"a","replayWorker":"a"}\n'
  );
});
