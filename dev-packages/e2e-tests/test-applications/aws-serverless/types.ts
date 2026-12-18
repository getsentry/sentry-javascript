import { awsIntegration, init, type NodeClient } from '@sentry/aws-serverless';
import { sentryEsbuildPlugin, type SentryEsbuildPluginOptions } from '@sentry/aws-serverless/esbuild';
import type { Plugin } from 'esbuild';

const client: NodeClient | undefined = init({ integrations: [awsIntegration()] });
const options: SentryEsbuildPluginOptions = { buildTimeInstrumentation: true };
const plugin: Plugin = sentryEsbuildPlugin(options);

// @ts-expect-error The bundled SDK must still reject invalid sample rates.
init({ tracesSampleRate: 'invalid' });
// @ts-expect-error The plugin option must remain a boolean.
sentryEsbuildPlugin({ buildTimeInstrumentation: 1 });
