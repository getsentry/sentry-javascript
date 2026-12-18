const tracing = typeof __SENTRY_TRACING__ === "undefined" || __SENTRY_TRACING__;
console.log(tracing ? "tracing kept" : "tracing excluded");
