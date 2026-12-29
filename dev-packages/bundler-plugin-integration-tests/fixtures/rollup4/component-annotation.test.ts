import { expect } from "vitest";
import { test } from "./utils";

test(import.meta.url, ({ runBundler, readOutputFiles }) => {
  runBundler();
  expect(readOutputFiles()).toMatchInlineSnapshot(`
    {
      "app.js": "!function(){try{var e="undefined"!=typeof globalThis?globalThis:self,r=e.Error,l=r.stackTraceLimit;try{l>1&&(r.stackTraceLimit=1)}catch(e){}try{e.SENTRY_RELEASE={id:"CURRENT_SHA"};var n=(new e.Error).stack;n&&(e._sentryDebugIds=e._sentryDebugIds||{},e._sentryDebugIds[n]="00000000-0000-0000-0000-000000000000",e._sentryDebugIdIdentifier="sentry-dbid-00000000-0000-0000-0000-000000000000");}finally{l>1&&(r.stackTraceLimit=l)}}catch(e){}}();import { jsx, jsxs } from 'react/jsx-runtime';

    function ComponentA() {
      return /*#__PURE__*/jsx("span", {
        "data-sentry-component": "ComponentA",
        "data-sentry-source-file": "component-a.jsx",
        children: "Component A"
      });
    }

    function App() {
      return /*#__PURE__*/jsxs("span", {
        "data-sentry-component": "App",
        "data-sentry-source-file": "app.jsx",
        children: [/*#__PURE__*/jsx(ComponentA, {
          "data-sentry-element": "ComponentA",
          "data-sentry-source-file": "app.jsx"
        }), ";"]
      });
    }

    export { App as default };
    ",
    }
  `);
});
