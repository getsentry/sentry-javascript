import type { InstrumentationConfig } from '../apmTypes';

const MODULE_NAME = 'knex';

const VERSION_RANGE = '>=0.95.0 <4';

// The three `Client` methods that create a builder. Wrapping them lets the subscriber capture the
// span active at builder-creation time, which is reused as the parent when the query runs later
// (often in a different async context).
const CLIENT_METHODS = ['queryBuilder', 'schemaBuilder', 'raw'] as const;

export const knexConfig = /* @__PURE__ */ ((): InstrumentationConfig[] => [
  {
    channelName: 'query',
    module: { name: MODULE_NAME, versionRange: VERSION_RANGE, filePath: 'lib/execution/runner.js' },
    functionQuery: { className: 'Runner', methodName: 'query', kind: 'Async' },
  },
  ...CLIENT_METHODS.map((methodName): InstrumentationConfig => ({
    channelName: methodName,
    module: { name: MODULE_NAME, versionRange: VERSION_RANGE, filePath: 'lib/client.js' },
    functionQuery: { className: 'Client', methodName, kind: 'Sync' },
  })),
])();

export const knexChannels = {
  KNEX_QUERY: 'orchestrion:knex:query',
  KNEX_QUERY_BUILDER: 'orchestrion:knex:queryBuilder',
  KNEX_SCHEMA_BUILDER: 'orchestrion:knex:schemaBuilder',
  KNEX_RAW: 'orchestrion:knex:raw',
} as const;
