import type { InstrumentedIntegrationName } from '@sentry/core';

/** The packages that an integration needs transformed, by the name of the integration. */
export interface InstrumentedIntegration {
  name: InstrumentedIntegrationName;
  modules: readonly string[];
  tracingOnly?: boolean;
}

/**
 * Build-time metadata mapping each channel-subscriber integration — by the
 * `exportName` it is published under from `@sentry/server-utils` — to the
 * instrumented packages (orchestrion `module.name`) whose channels it
 * consumes.
 *
 * Kept in a separate, factory-free module on purpose: the module-injected
 * transform (reachable from every orchestrion bundler plugin) reads this to
 * generate the tiny snippet it injects into each instrumented file, and must
 * not drag any subscriber code — or its `@sentry/core` span machinery — into
 * the plugin's own build to do so.
 *
 * `name` is the name of the integration, which users pass to the `exclude` options.
 * `exportName` must be a named export of `@sentry/server-utils`.
 * `tracingOnly` marks the integrations of `getTracingIntegrations()`. When tracing is off,
 * the runtime hook does not transform their packages.
 * `modules` must match `module.name` values in `SENTRY_INSTRUMENTATIONS` — e.g.
 * `postgresIntegration` covers both `pg` and `pg-pool`, and `redisIntegration`
 * covers `redis`, `@redis/client` and `ioredis`.
 */
export const CHANNEL_INTEGRATION_DEFINITIONS = [
  { name: 'Postgres', exportName: 'postgresIntegration', tracingOnly: true, modules: ['pg', 'pg-pool'] },
  { name: 'PostgresJs', exportName: 'postgresJsIntegration', tracingOnly: true, modules: ['postgres'] },
  { name: 'Neon', exportName: 'neonIntegration', tracingOnly: true, modules: ['@neondatabase/serverless'] },
  {
    name: 'ClickHouse',
    exportName: 'clickhouseIntegration',
    tracingOnly: true,
    modules: ['@clickhouse/client', '@clickhouse/client-web', '@clickhouse/client-common'],
  },
  { name: 'Prisma', exportName: 'prismaIntegration', tracingOnly: true, modules: ['@prisma/orm-family-sql'] },
  { name: 'Mysql', exportName: 'mysqlIntegration', tracingOnly: true, modules: ['mysql'] },
  { name: 'Mysql2', exportName: 'mysql2Integration', tracingOnly: true, modules: ['mysql2'] },
  { name: 'Mongo', exportName: 'mongoIntegration', tracingOnly: true, modules: ['mongodb'] },
  { name: 'Mongoose', exportName: 'mongooseIntegration', tracingOnly: true, modules: ['mongoose'] },
  { name: 'Knex', exportName: 'knexIntegration', tracingOnly: true, modules: ['knex'] },
  { name: 'Tedious', exportName: 'tediousIntegration', tracingOnly: true, modules: ['tedious'] },
  { name: 'GenericPool', exportName: 'genericPoolIntegration', tracingOnly: true, modules: ['generic-pool'] },
  { name: 'LruMemoizer', exportName: 'lruMemoizerIntegration', tracingOnly: true, modules: ['lru-memoizer'] },
  { name: 'OpenAI', exportName: 'openAIIntegration', tracingOnly: true, modules: ['openai'] },
  { name: 'Anthropic_AI', exportName: 'anthropicAIIntegration', tracingOnly: true, modules: ['@anthropic-ai/sdk'] },
  { name: 'Google_GenAI', exportName: 'googleGenAIIntegration', tracingOnly: true, modules: ['@google/genai'] },
  { name: 'Mistral', exportName: 'mistralAIIntegration', tracingOnly: true, modules: ['@mistralai/mistralai'] },
  { name: 'OpenRouter', exportName: 'openRouterIntegration', tracingOnly: true, modules: ['@openrouter/sdk'] },
  { name: 'Groq', exportName: 'groqIntegration', tracingOnly: true, modules: ['groq-sdk'] },
  { name: 'TogetherAI', exportName: 'togetherAIIntegration', tracingOnly: true, modules: ['together-ai'] },
  { name: 'TypeSafe', exportName: 'typesafeIntegration', tracingOnly: true, modules: ['@typesafe-ai/sdk'] },
  { name: 'VercelAI', exportName: 'vercelAIIntegration', tracingOnly: true, modules: ['ai'] },
  {
    name: 'LangChain',
    exportName: 'langChainIntegration',
    tracingOnly: true,
    modules: [
      '@langchain/core',
      '@langchain/openai',
      '@langchain/google-common',
      '@langchain/google-genai',
      '@langchain/mistralai',
      '@langchain/typesafe',
    ],
  },
  { name: 'LangGraph', exportName: 'langGraphIntegration', tracingOnly: true, modules: ['@langchain/langgraph'] },
  { name: 'Mastra', exportName: 'mastraIntegration', tracingOnly: true, modules: ['@mastra/core'] },
  { name: 'TanStackAI', exportName: 'tanstackAIIntegration', tracingOnly: true, modules: ['@tanstack/ai'] },
  { name: 'Flue', exportName: 'flueIntegration', modules: ['@flue/runtime'] },
  { name: 'PiAi', exportName: 'piAiIntegration', tracingOnly: true, modules: ['@earendil-works/pi-ai'] },
  {
    name: 'PiDurable',
    exportName: 'piDurableIntegration',
    tracingOnly: true,
    modules: ['@earendil-works/pi-durable', 'agents'],
  },
  {
    name: 'McpServer',
    exportName: 'mcpServerIntegration',
    modules: ['@modelcontextprotocol/server', '@modelcontextprotocol/sdk'],
  },
  {
    name: 'Aws',
    exportName: 'awsIntegration',
    tracingOnly: true,
    modules: ['@aws-sdk/smithy-client', '@smithy/core', '@smithy/smithy-client'],
  },
  {
    name: 'Firebase',
    exportName: 'firebaseIntegration',
    tracingOnly: true,
    modules: ['@firebase/firestore', 'firebase-functions'],
  },
  { name: 'Amqplib', exportName: 'amqplibIntegration', tracingOnly: true, modules: ['amqplib'] },
  { name: 'Hapi', exportName: 'hapiIntegration', modules: ['@hapi/hapi'] },
  { name: 'Hono', exportName: 'honoIntegration', modules: ['hono'] },
  { name: 'ORPC', exportName: 'orpcIntegration', modules: ['@orpc/server'] },
  { name: 'Koa', exportName: 'koaIntegration', modules: ['koa'] },
  { name: 'Express', exportName: 'expressIntegration', modules: ['express', 'router'] },
  { name: 'Graphql', exportName: 'graphqlIntegration', tracingOnly: true, modules: ['graphql'] },
  { name: 'Kafka', exportName: 'kafkaIntegration', tracingOnly: true, modules: ['kafkajs'] },
  { name: 'Redis', exportName: 'redisIntegration', tracingOnly: true, modules: ['redis', '@redis/client', 'ioredis'] },
  { name: 'Dataloader', exportName: 'dataloaderIntegration', tracingOnly: true, modules: ['dataloader'] },
  { name: 'Nitro', exportName: 'nitroIntegration', modules: ['h3'] },
] as const satisfies ReadonlyArray<InstrumentedIntegration & { exportName: string }>;

/** Look up the subscriber export name for an instrumented package, if any. */
export function subscriberExportForModule(moduleName: string): string | undefined {
  return CHANNEL_INTEGRATION_DEFINITIONS.find(d => (d.modules as readonly string[]).includes(moduleName))?.exportName;
}
