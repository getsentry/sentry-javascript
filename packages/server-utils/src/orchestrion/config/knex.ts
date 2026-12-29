import type { InstrumentationConfig } from '../apmTypes';

const MODULE_NAME = 'knex';

// The three `Client` methods that create a builder. Wrapping them lets the subscriber capture the
// span active at builder-creation time, which is reused as the parent when the query runs later
// (often in a different async context).
const CLIENT_METHODS = ['queryBuilder', 'schemaBuilder', 'raw'] as const;

// Before 0.95.0, `Runner` and `Client` are constructor functions. `className` would match the constructor there,
// so the configs for those versions match only the method name.
const CLIENTS = [
  { versionRange: '>=0.95.0 <4', filePath: 'lib/client.js', className: 'Client' },
  { versionRange: '>=0.10.0 <0.95.0', filePath: 'lib/client.js' },
  // 0.18 has no `lib`.
  { versionRange: '>=0.18.0 <0.19.0', filePath: 'src/client.js' },
];

export const knexConfig = /* @__PURE__ */ ((): InstrumentationConfig[] => [
  {
    channelName: 'query',
    module: { name: MODULE_NAME, versionRange: '>=0.95.0 <4', filePath: 'lib/execution/runner.js' },
    functionQuery: { className: 'Runner', methodName: 'query', kind: 'Async' },
  },
  {
    channelName: 'query',
    module: { name: MODULE_NAME, versionRange: '>=0.19.0 <0.95.0', filePath: 'lib/runner.js' },
    functionQuery: { methodName: 'query', kind: 'Async' },
  },
  {
    channelName: 'query',
    module: { name: MODULE_NAME, versionRange: '>=0.18.0 <0.19.0', filePath: 'src/runner.js' },
    functionQuery: { methodName: 'query', kind: 'Async' },
  },
  // Here the method is wrapped: `query: Promise.method(function (obj) {...})`.
  {
    channelName: 'query',
    module: { name: MODULE_NAME, versionRange: '>=0.10.0 <0.18.0', filePath: 'lib/runner.js' },
    astQuery: 'Property[key.name="query"] > CallExpression > FunctionExpression',
    functionQuery: { kind: 'Async' },
  },
  ...CLIENTS.flatMap(({ versionRange, filePath, className }) =>
    CLIENT_METHODS.map((methodName): InstrumentationConfig => ({
      channelName: methodName,
      module: { name: MODULE_NAME, versionRange, filePath },
      functionQuery: className ? { className, methodName, kind: 'Sync' } : { methodName, kind: 'Sync' },
    })),
  ),
])();

export const knexChannels = {
  KNEX_QUERY: 'orchestrion:knex:query',
  KNEX_QUERY_BUILDER: 'orchestrion:knex:queryBuilder',
  KNEX_SCHEMA_BUILDER: 'orchestrion:knex:schemaBuilder',
  KNEX_RAW: 'orchestrion:knex:raw',
} as const;
