import { expect } from "vitest";
import { test } from "./utils";

test(import.meta.url, ({ runBundler, readOutputFiles }) => {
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
    			e.SENTRY_RELEASE = { id: "build-information-injection-test" };
    			e.SENTRY_BUILD_INFO = {
    				"deps": [
    					"@sentry/bundler-plugins",
    					"@vitejs/plugin-react",
    					"react",
    					"vite",
    					"vite-plugin-sri3"
    				],
    				"depsVersions": {
    					"react": 19,
    					"vite": 8
    				},
    				"nodeVersion":"NODE_VERSION"
    			};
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
});
