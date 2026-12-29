import { expect } from "vitest";
import { test } from "./utils";

test(import.meta.url, ({ runBundler, readOutputFiles, runFileInNode }) => {
  runBundler();
  expect(readOutputFiles()).toMatchInlineSnapshot(`
    {
      "chunk.js": "// src/common.js
    function add(a, b) {
      return a + b;
    }

    export {
      add
    };
    ",
      "entry1.js": "import {
      add
    } from "./chunk.js";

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

    // src/entry1.js
    console.log(add(1, 2));

    // src/entry1.js?sentryDebugIdProxy=true
    var entry1_default = void 0;
    export {
      entry1_default as default
    };
    ",
      "entry2.js": "import {
      add
    } from "./chunk.js";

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

    // src/entry2.js
    console.log(add(2, 4));

    // src/entry2.js?sentryDebugIdProxy=true
    var entry2_default = void 0;
    export {
      entry2_default as default
    };
    ",
    }
  `);

  const output1 = runFileInNode("entry1.js");
  expect(output1).toMatchInlineSnapshot(`
    "3
    "
  `);
  const output2 = runFileInNode("entry2.js");
  expect(output2).toMatchInlineSnapshot(`
    "6
    "
  `);
});
