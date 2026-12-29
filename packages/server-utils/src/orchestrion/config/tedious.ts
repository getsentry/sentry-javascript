import type { InstrumentationConfig } from '../apmTypes';

import { getModuleNames } from './module-names';

const MODULE_NAME = 'tedious';

const FILE_PATH = 'lib/connection.js';

// `Connection` methods that dispatch a request (each traced as one db span) plus `connect`, which the
// subscriber wraps for bookkeeping only (tracking the connection's active database, read into `db.name`).
// All return synchronously; the request completes later via its callback/events, so the subscriber owns
// span-ending rather than the channel lifecycle.
const METHODS = ['connect', 'execSql', 'execSqlBatch', 'callProcedure', 'execBulkLoad', 'prepare', 'execute'] as const;

export const tediousConfig = /* @__PURE__ */ ((): InstrumentationConfig[] =>
  METHODS.flatMap((methodName): InstrumentationConfig[] => [
    {
      channelName: methodName,
      module: { name: MODULE_NAME, versionRange: '>=3.0.0 <21', filePath: FILE_PATH },
      functionQuery: { className: 'Connection', methodName, kind: 'Sync' },
    },
    // Older versions assign the methods to `Connection.prototype`. `className` would match the constructor there.
    {
      channelName: methodName,
      module: { name: MODULE_NAME, versionRange: '>=1.11.0 <3.0.0', filePath: FILE_PATH },
      functionQuery: { expressionName: methodName, kind: 'Sync' },
    },
  ]))();

export const tediousModuleNames = /* @__PURE__ */ getModuleNames(tediousConfig);

export const tediousChannels = {
  TEDIOUS_CONNECT: 'orchestrion:tedious:connect',
  TEDIOUS_EXEC_SQL: 'orchestrion:tedious:execSql',
  TEDIOUS_EXEC_SQL_BATCH: 'orchestrion:tedious:execSqlBatch',
  TEDIOUS_CALL_PROCEDURE: 'orchestrion:tedious:callProcedure',
  TEDIOUS_EXEC_BULK_LOAD: 'orchestrion:tedious:execBulkLoad',
  TEDIOUS_PREPARE: 'orchestrion:tedious:prepare',
  TEDIOUS_EXECUTE: 'orchestrion:tedious:execute',
} as const;
