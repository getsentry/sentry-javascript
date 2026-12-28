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
   * The names of the integrations whose packages the SDK does not instrument, for example `['Prisma']`.
   *
   * These integrations then record no data for these packages. All other packages stay instrumented.
   */
  exclude?: InstrumentedIntegrationName[];
}
