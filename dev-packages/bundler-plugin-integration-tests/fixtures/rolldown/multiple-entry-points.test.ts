import { expect } from "vitest";
import { test } from "./utils";

test(import.meta.url, ({ runBundler, readOutputFiles, runFileInNode }) => {
  runBundler();
  expect(readOutputFiles()).toMatchInlineSnapshot(`
    {
      "common.js": "//#region src/common.js
    (function() {
    	try {
    		var e = "undefined" != typeof globalThis ? globalThis : self, r = e.Error, l = r.stackTraceLimit;
    		try {
    			l > 1 && (r.stackTraceLimit = 1);
    		} catch (e) {}
    		try {
    			var n = new e.Error().stack;
    			n && (e._sentryDebugIds = e._sentryDebugIds || {}, e._sentryDebugIds[n] = "00000000-0000-0000-0000-000000000000", e._sentryDebugIdIdentifier = "sentry-dbid-00000000-0000-0000-0000-000000000000");
    		} finally {
    			l > 1 && (r.stackTraceLimit = l);
    		}
    	} catch (e) {}
    })();
    function add(a, b) {
    	return a + b;
    }
    //#endregion
    export { add as t };
    ",
      "entry1.js": "(function() {
    	try {
    		var e = "undefined" != typeof globalThis ? globalThis : self, r = e.Error, l = r.stackTraceLimit;
    		try {
    			l > 1 && (r.stackTraceLimit = 1);
    		} catch (e) {}
    		try {
    			var n = new e.Error().stack;
    			n && (e._sentryDebugIds = e._sentryDebugIds || {}, e._sentryDebugIds[n] = "00000000-0000-0000-0000-000000000000", e._sentryDebugIdIdentifier = "sentry-dbid-00000000-0000-0000-0000-000000000000");
    		} finally {
    			l > 1 && (r.stackTraceLimit = l);
    		}
    	} catch (e) {}
    })();
    import { t as add } from "./common.js";
    //#region src/entry1.js
    console.log(add(1, 2));
    //#endregion
    ",
      "entry2.js": "(function() {
    	try {
    		var e = "undefined" != typeof globalThis ? globalThis : self, r = e.Error, l = r.stackTraceLimit;
    		try {
    			l > 1 && (r.stackTraceLimit = 1);
    		} catch (e) {}
    		try {
    			var n = new e.Error().stack;
    			n && (e._sentryDebugIds = e._sentryDebugIds || {}, e._sentryDebugIds[n] = "00000000-0000-0000-0000-000000000000", e._sentryDebugIdIdentifier = "sentry-dbid-00000000-0000-0000-0000-000000000000");
    		} finally {
    			l > 1 && (r.stackTraceLimit = l);
    		}
    	} catch (e) {}
    })();
    import { t as add } from "./common.js";
    //#region src/entry2.js
    console.log(add(2, 4));
    //#endregion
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
