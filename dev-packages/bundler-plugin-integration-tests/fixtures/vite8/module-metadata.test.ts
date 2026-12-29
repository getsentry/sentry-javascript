import { expect } from "vitest";
import { test } from "./utils";

test(import.meta.url, ({ runBundler, readOutputFiles, runFileInNode }) => {
  runBundler();
  expect(readOutputFiles()).toMatchInlineSnapshot(`
    {
      "basic.js": "//#region src/basic.js
    (function() {
    	try {
    		var e = "undefined" != typeof globalThis ? globalThis : self, r = e.Error, l = r.stackTraceLimit;
    		try {
    			l > 1 && (r.stackTraceLimit = 1);
    		} catch (e) {}
    		try {
    			e.SENTRY_RELEASE = { id: "CURRENT_SHA" };
    			e._sentryModuleMetadata = e._sentryModuleMetadata || {}, e._sentryModuleMetadata[new e.Error().stack] = function(e) {
    				for (var n = 1; n < arguments.length; n++) {
    					var a = arguments[n];
    					if (null != a) for (var t in a) a.hasOwnProperty(t) && (e[t] = a[t]);
    				}
    				return e;
    			}({}, e._sentryModuleMetadata[new e.Error().stack], {
    				"something": "value",
    				"another": 999
    			});
    			var n = new e.Error().stack;
    			n && (e._sentryDebugIds = e._sentryDebugIds || {}, e._sentryDebugIds[n] = "00000000-0000-0000-0000-000000000000", e._sentryDebugIdIdentifier = "sentry-dbid-00000000-0000-0000-0000-000000000000");
    		} finally {
    			l > 1 && (r.stackTraceLimit = l);
    		}
    	} catch (e) {}
    })();
    console.log("hello world");
    //#endregion
    ",
    }
  `);

  const output = runFileInNode("basic.js");
  expect(output).toBe("hello world\n");
});
