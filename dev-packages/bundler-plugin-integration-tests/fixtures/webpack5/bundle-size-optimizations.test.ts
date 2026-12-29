import { expect } from "vitest";
import { test } from "./utils";

test(import.meta.url, ({ runBundler, readOutputFiles, runFileInNode }) => {
  runBundler();
  expect(readOutputFiles()).toMatchInlineSnapshot(`
    {
      "bundle.js": "/******/ !function(){try{var e="undefined"!=typeof globalThis?globalThis:self,r=e.Error,l=r.stackTraceLimit;try{l>1&&(r.stackTraceLimit=1)}catch(e){}try{e.SENTRY_RELEASE={id:"CURRENT_SHA"};var n=(new e.Error).stack;n&&(e._sentryDebugIds=e._sentryDebugIds||{},e._sentryDebugIds[n]="00000000-0000-0000-0000-000000000000",e._sentryDebugIdIdentifier="sentry-dbid-00000000-0000-0000-0000-000000000000");}finally{l>1&&(r.stackTraceLimit=l)}}catch(e){}}();(() => { // webpackBootstrap
    /******/ 	"use strict";
    console.log(
      JSON.stringify({
        debug:  false ? 0 : "b",
        trace:  false ? 0 : "b",
        replayCanvas:  true ? "a" : 0,
        replayIframe:  true ? "a" : 0,
        replayShadowDom:  true ? "a" : 0,
        replayWorker:  true ? "a" : 0,
      })
    );

    /******/ })()
    ;",
    }
  `);

  const output = runFileInNode("bundle.js");
  expect(output).toMatchInlineSnapshot(`
    "{"debug":"b","trace":"b","replayCanvas":"a","replayIframe":"a","replayShadowDom":"a","replayWorker":"a"}
    "
  `);
});
