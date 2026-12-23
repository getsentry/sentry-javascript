import type { InstrumentationConfig } from '../apmTypes';

import { getModuleNames } from './module-names';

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

export const mcpClientConfig = /* @__PURE__ */ (() => [...mcpClientV1Config] satisfies InstrumentationConfig[])();

export const mcpClientModuleNames = /* @__PURE__ */ getModuleNames(mcpClientConfig);

export const mcpClientChannels = {
  MCP_CLIENT_V1_CONSTRUCTOR: 'orchestrion:@modelcontextprotocol/sdk:mcpClientConstructor',
} as const;
