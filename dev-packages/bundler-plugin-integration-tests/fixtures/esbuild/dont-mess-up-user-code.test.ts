import { expect } from "vitest";
import { test } from "./utils";

test(import.meta.url, ({ runBundler, readOutputFiles, runFileInNode }) => {
  runBundler();
  expect(readOutputFiles()).toMatchInlineSnapshot(`
    {
      "index.js": "(() => {
      // _sentry-injection-stub
      !(function() {
        try {
          var e = "undefined" != typeof globalThis ? globalThis : self, r = e.Error, l = r.stackTraceLimit;
          try {
            l > 1 && (r.stackTraceLimit = 1);
          } catch (e2) {
          }
          try {
            e.SENTRY_RELEASE = { id: "I am release!" };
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

      // src/import.js
      console.log("I am import!");

      // src/index.js
      console.log("I am index!");

      // src/index.js?sentryDebugIdProxy=true
      var index_default = void 0;
    })();
    //# sourceMappingURL=index.js.map
    ",
      "index.js.map": "{"version":3,"sources":["../../_sentry-injection-stub","sentry-debug-id-stub:_sentry-debug-id-injection-stub?sentry-module-id=00000000-0000-0000-0000-000000000000","../../src/import.js","../../src/index.js","../../src/index.js"],"sourcesContent":["!function(){try{var e=\\"undefined\\"!=typeof globalThis?globalThis:self,r=e.Error,l=r.stackTraceLimit;try{l>1&&(r.stackTraceLimit=1)}catch(e){}try{e.SENTRY_RELEASE={id:\\"I am release!\\"};}finally{l>1&&(r.stackTraceLimit=l)}}catch(e){}}();","!function(){try{var e=\\"undefined\\"!=typeof globalThis?globalThis:self,r=e.Error,l=r.stackTraceLimit;try{l>1&&(r.stackTraceLimit=1)}catch(e){}try{var n=(new e.Error).stack;n&&(e._sentryDebugIds=e._sentryDebugIds||{},e._sentryDebugIds[n]=\\"00000000-0000-0000-0000-000000000000\\",e._sentryDebugIdIdentifier=\\"sentry-dbid-00000000-0000-0000-0000-000000000000\\");}finally{l>1&&(r.stackTraceLimit=l)}}catch(e){}}();","// eslint-disable-next-line no-console\\nconsole.log(\\"I am import!\\");\\n\\nexport {};\\n","import \\"./import\\";\\n\\n// eslint-disable-next-line no-console\\nconsole.log(\\"I am index!\\");\\n","\\n              import \\"_sentry-debug-id-injection-stub\\";\\n              import * as OriginalModule from \\"./src/index.js\\";\\n              export default OriginalModule.default;\\n              export * from \\"./src/index.js\\";"],"mappings":";;AAAA,IAAC,WAAU;AAAC,QAAG;AAAC,UAAI,IAAE,eAAa,OAAO,aAAW,aAAW,MAAK,IAAE,EAAE,OAAM,IAAE,EAAE;AAAgB,UAAG;AAAC,YAAE,MAAI,EAAE,kBAAgB;AAAA,MAAE,SAAOA,IAAE;AAAA,MAAC;AAAC,UAAG;AAAC,UAAE,iBAAe,EAAC,IAAG,gBAAe;AAAA,MAAE,UAAC;AAAQ,YAAE,MAAI,EAAE,kBAAgB;AAAA,MAAE;AAAA,IAAC,SAAOA,IAAE;AAAA,IAAC;AAAA,EAAC,GAAE;;;ACAvO,IAAC,WAAU;AAAC,QAAG;AAAC,UAAI,IAAE,eAAa,OAAO,aAAW,aAAW,MAAK,IAAE,EAAE,OAAM,IAAE,EAAE;AAAgB,UAAG;AAAC,YAAE,MAAI,EAAE,kBAAgB;AAAA,MAAE,SAAOC,IAAE;AAAA,MAAC;AAAC,UAAG;AAAC,YAAI,IAAG,IAAI,EAAE,QAAO;AAAM,cAAI,EAAE,kBAAgB,EAAE,mBAAiB,CAAC,GAAE,EAAE,gBAAgB,CAAC,IAAE,wCAAuC,EAAE,2BAAyB;AAAA,MAAoD,UAAC;AAAQ,YAAE,MAAI,EAAE,kBAAgB;AAAA,MAAE;AAAA,IAAC,SAAOA,IAAE;AAAA,IAAC;AAAA,EAAC,GAAE;;;ACClZ,UAAQ,IAAI,cAAc;;;ACE1B,UAAQ,IAAI,aAAa;;;ACAX,MAAO,gBAAuB;","names":["e","e"]}",
    }
  `);

  const output = runFileInNode("index.js");
  expect(output).toContain("I am import!");
  expect(output).toContain("I am index!");
});
