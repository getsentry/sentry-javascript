import { expect } from "vitest";
import { test } from "./utils";

test(import.meta.url, ({ runBundler, readOutputFiles, runFileInNode }) => {
  runBundler();
  expect(readOutputFiles()).toMatchInlineSnapshot(`
    {
      "bundle.js": "!(function() {
      try {
        var e = "undefined" != typeof globalThis ? globalThis : self, r = e.Error, l = r.stackTraceLimit;
        try {
          l > 1 && (r.stackTraceLimit = 1);
        } catch (e2) {
        }
        try {
          e.SENTRY_RELEASE = { id: "CURRENT_SHA" };
          var n = new e.Error().stack;
          n && (e._sentryDebugIds = e._sentryDebugIds || {}, e._sentryDebugIds[n] = "00000000-0000-0000-0000-000000000000", e._sentryDebugIdIdentifier = "sentry-dbid-00000000-0000-0000-0000-000000000000");
        } finally {
          l > 1 && (r.stackTraceLimit = l);
        }
      } catch (e2) {
      }
    })();
    console.log(
      JSON.stringify({
        debug: "b",
        trace: "b",
        replayCanvas: "a",
        replayIframe: "a",
        replayShadowDom: "a",
        replayWorker: "a"
      })
    );
    ",
    }
  `);

  const output = runFileInNode("bundle.js");
  expect(output).toMatchInlineSnapshot(`
    "{"debug":"b","trace":"b","replayCanvas":"a","replayIframe":"a","replayShadowDom":"a","replayWorker":"a"}
    "
  `);
});
