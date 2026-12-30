/**
 * The field of a `proxy` route rule that has the key of the rule, for example `/api/**`. The module sets it at build
 * time, and the server reads it to name a proxied request.
 */
export const PROXY_RULE_ROUTE_FIELD = '_sentryRoute';
