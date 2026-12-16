import type { InstrumentationConfig } from '../apmTypes';

import { getModuleNames } from './module-names';

// `@modelcontextprotocol/client` v2 ships pre-bundled (tsdown). `class Client` lives in `dist/index.{mjs,cjs}` up to
// 2.3.x and in a content-hashed `dist/public-<hash>.{mjs,cjs}` chunk from 2.4.0, so the pattern matches both and
// `className: 'Client'` stays the real selector.
const mcpClientV2Config: InstrumentationConfig[] = [
  {
    channelName: 'mcpClientConstructor',
    module: {
      name: '@modelcontextprotocol/client',
      versionRange: '>=2.0.0 <3',
      filePath: /^dist\/(?:index|public-[\w-]+)\.(?:cjs|mjs)$/,
    },
    functionQuery: { className: 'Client' },
  },
];

// `@modelcontextprotocol/sdk` v1 ships unbundled, so `Client` sits at `dist/{cjs,esm}/client/index.js`.
const mcpClientV1Config: InstrumentationConfig[] = [
  {
    channelName: 'mcpClientConstructor',
    module: {
      name: '@modelcontextprotocol/sdk',
      versionRange: '>=1.9.0 <2',
      filePath: /(?:^|\/)client\/index\.js$/,
    },
    functionQuery: { className: 'Client' },
  },
];

export const mcpClientConfig = /* @__PURE__ */ (() =>
  [...mcpClientV2Config, ...mcpClientV1Config] satisfies InstrumentationConfig[])();

export const mcpClientModuleNames = /* @__PURE__ */ getModuleNames(mcpClientConfig);

export const mcpClientChannels = {
  MCP_CLIENT_V2_CONSTRUCTOR: 'orchestrion:@modelcontextprotocol/client:mcpClientConstructor',
  MCP_CLIENT_V1_CONSTRUCTOR: 'orchestrion:@modelcontextprotocol/sdk:mcpClientConstructor',
} as const;
