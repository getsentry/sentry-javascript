import type { InstrumentationConfig } from '../apmTypes';

import { getModuleNames } from './module-names';
import { registrationOnly } from './registration-only';

export const ioredisConfig = /* @__PURE__ */ (() =>
  [
    registrationOnly({ name: 'ioredis', versionRange: '>=5.11.0', filePath: 'built/Redis.js' }),
    // ioredis `<5.11.0` (>=5.11.0 publishes its own `ioredis:*` diagnostics_channel)
    // `Async` returns a new promise. ioredis drops the return value of `sendCommand` (pipelines, offline queue), and
    // users drop it when they pass a callback, so a handled error would also cause an `unhandledRejection`.
    ...['lib/redis.js', 'built/redis.js', 'built/redis/index.js'].flatMap((filePath): InstrumentationConfig[] => [
      {
        channelName: 'command',
        module: { name: 'ioredis', versionRange: '>=2.0.0 <5.0.0', filePath },
        functionQuery: { expressionName: 'sendCommand', kind: 'Sync' },
      },
      {
        channelName: 'connect',
        module: { name: 'ioredis', versionRange: '>=2.0.0 <5.0.0', filePath },
        functionQuery: { expressionName: 'connect', kind: 'Auto' },
      },
    ]),
    // Creates the promise of a command, and its `resolve` and `reject`.
    ...['lib/command.js', 'built/command.js'].map((filePath): InstrumentationConfig => ({
      channelName: 'command-promise',
      module: { name: 'ioredis', versionRange: '>=2.0.0 <4.2.1', filePath },
      functionQuery: { expressionName: 'initPromise', kind: 'Sync' },
    })),
    ...[
      { versionRange: '>=4.2.1 <5.0.0', filePath: 'built/command.js' },
      { versionRange: '>=5.0.0 <5.11.0', filePath: 'built/Command.js' },
    ].map((module): InstrumentationConfig => ({
      channelName: 'command-promise',
      module: { name: 'ioredis', ...module },
      functionQuery: { className: 'Command', methodName: 'initPromise', kind: 'Sync' },
    })),
    {
      channelName: 'command',
      module: { name: 'ioredis', versionRange: '>=5.0.0 <5.11.0', filePath: 'built/Redis.js' },
      functionQuery: { className: 'Redis', methodName: 'sendCommand', kind: 'Sync' },
    },
    {
      channelName: 'connect',
      module: { name: 'ioredis', versionRange: '>=5.0.0 <5.11.0', filePath: 'built/Redis.js' },
      functionQuery: { className: 'Redis', methodName: 'connect', kind: 'Auto' },
    },
  ] satisfies InstrumentationConfig[])();

export const ioredisModuleNames = /* @__PURE__ */ getModuleNames(ioredisConfig);

export const ioredisChannels = {
  IOREDIS_COMMAND: 'orchestrion:ioredis:command',
  IOREDIS_COMMAND_PROMISE: 'orchestrion:ioredis:command-promise',
  IOREDIS_CONNECT: 'orchestrion:ioredis:connect',
} as const;
