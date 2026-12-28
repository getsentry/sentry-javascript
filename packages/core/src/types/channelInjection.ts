/** The name of an integration whose packages the SDK can instrument, for example `Prisma` or `Postgres`. */
export type InstrumentedIntegrationName =
  | 'Amqplib'
  | 'Anthropic_AI'
  | 'Aws'
  | 'ClickHouse'
  | 'CronJob'
  | 'Dataloader'
  | 'Express'
  | 'Firebase'
  | 'Flue'
  | 'GenericPool'
  | 'Google_GenAI'
  | 'Graphql'
  | 'Groq'
  | 'Hapi'
  | 'Hono'
  | 'Kafka'
  | 'Knex'
  | 'Koa'
  | 'LangChain'
  | 'LangGraph'
  | 'LruMemoizer'
  | 'Mastra'
  | 'McpServer'
  | 'Mistral'
  | 'Mongo'
  | 'Mongoose'
  | 'Mysql'
  | 'Mysql2'
  | 'Neon'
  | 'Nest'
  | 'Nitro'
  | 'NodeCron'
  | 'NodeSchedule'
  | 'OpenAI'
  | 'OpenRouter'
  | 'ORPC'
  | 'PiAi'
  | 'PiDurable'
  | 'Postgres'
  | 'PostgresJs'
  | 'Prisma'
  | 'Redis'
  | 'Remix'
  | 'RemixV3'
  | 'TanStackAI'
  | 'Tedious'
  | 'TogetherAI'
  | 'TypeSafe'
  | 'VercelAI';

export interface ChannelInjectionOptions {
  /**
   * The names of the integrations whose libraries the SDK does not instrument at all.
   *
   * This is an escape hatch. Use it with great caution, only when instrumenting a library breaks your
   * app and nothing else works. Do not use it to improve performance: Sentry then records no data for
   * these libraries.
   */
  // `string & {}` accepts any name, but keeps the known names as suggestions in editors.
  exclude?: (InstrumentedIntegrationName | (string & {}))[];
}

export interface RuntimeChannelInjectionOptions extends ChannelInjectionOptions {
  /**
   * Set this to `true` to also instrument libraries that only need tracing when tracing is off, for
   * example when you add their integration after `init()`. `exclude` still applies.
   *
   * @default false
   */
  includeTracingOnly?: boolean;
}
