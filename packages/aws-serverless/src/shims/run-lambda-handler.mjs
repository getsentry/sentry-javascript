// Shipped as `build/npm/run-lambda-handler.mjs`, so the path is relative to that file. The Lambda runtime
// loads this file by path, and the `.mjs` extension makes it ESM without a `package.json` lookup.
export { handler } from './esm/run-lambda-handler.js';
