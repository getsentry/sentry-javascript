import { parseSemver } from '@sentry/core';

export const NODE_VERSION = /* @__PURE__ */ (() =>
  parseSemver(process.versions.node) as { major: number; minor: number; patch: number })();
export const NODE_MAJOR = /* @__PURE__ */ (() => NODE_VERSION.major)();
export const NODE_MINOR = /* @__PURE__ */ (() => NODE_VERSION.minor)();
