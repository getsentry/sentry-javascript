import type { InstrumentationConfig } from '../apmTypes';
import { getModuleNames } from './module-names';

const rpcHandlerCodecModule = {
  name: '@orpc/server',
  versionRange: '>=2.0.0-0 <3',
  filePath: 'dist/adapters/standard/rpc-handler-codec.js',
};

export const orpcConfig = [
  {
    channelName: 'executeProcedure',
    module: { name: '@orpc/server', versionRange: '>=2.0.0-0 <3', filePath: 'dist/procedure-client.js' },
    functionQuery: { functionName: 'executeProcedureInternal', kind: 'Async' },
  },
  {
    channelName: 'encodeOutput',
    module: rpcHandlerCodecModule,
    functionQuery: { className: 'RPCHandlerCodec', methodName: 'encodeOutput', kind: 'Sync' },
  },
  {
    channelName: 'encodeError',
    module: rpcHandlerCodecModule,
    functionQuery: { className: 'RPCHandlerCodec', methodName: 'encodeError', kind: 'Sync' },
  },
] satisfies InstrumentationConfig[];

export const orpcModuleNames = /* @__PURE__ */ getModuleNames(orpcConfig);

export const orpcChannels = {
  ORPC_EXECUTE_PROCEDURE: 'orchestrion:@orpc/server:executeProcedure',
  ORPC_ENCODE_OUTPUT: 'orchestrion:@orpc/server:encodeOutput',
  ORPC_ENCODE_ERROR: 'orchestrion:@orpc/server:encodeError',
} as const;
