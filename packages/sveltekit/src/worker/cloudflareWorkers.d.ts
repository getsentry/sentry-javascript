// `@cloudflare/workers-types` declares this module, but pulling it in would also add Workers globals
// that clash with the DOM lib the client half of this package is checked against. Only the exports
// the SDK reads are declared here; the declaration is build-time only and never emitted.
declare module 'cloudflare:workers' {
  export const env: unknown;
  export function waitUntil(promise: Promise<unknown>): void;
}
