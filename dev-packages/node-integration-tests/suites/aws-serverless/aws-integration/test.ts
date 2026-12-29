import type { SerializedStreamedSpanContainer } from '@sentry/core';
import { afterAll, describe, expect } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

// The suite runs twice on CI: once with the OTel `Aws` integration (default) and once with the
// orchestrion diagnostics-channel integration auto-injected (`INJECT_ORCHESTRION`). Both emit the
// same spans; only the origin differs.
const RPC_ORIGIN = 'auto.rpc.aws_sdk';
const DB_ORIGIN = 'auto.db.aws_sdk';
const QUEUE_ORIGIN = 'auto.queue.aws_sdk';

function awsClients(version: string): Record<string, string> {
  return Object.fromEntries(
    ['dynamodb', 'kinesis', 'lambda', 's3', 'secrets-manager', 'sfn', 'sns', 'sqs'].map(service => [
      `@aws-sdk/client-${service}`,
      version,
    ]),
  );
}

// The instrumented smithy `Client` class moved between packages and files over the aws-sdk versions, so we run the
// exact same assertions against one version for each location. The current aws-sdk is resolved from the workspace.
const LEGACY_AWS_SDK_DEPENDENCIES = {
  ...awsClients('3.1041.0'),
  // Pin the smithy layer to the pre-`@smithy/core` versions, otherwise the 3.1041.0 clients still
  // resolve `@smithy/smithy-client` >= 4.13 (which routes through `@smithy/core` >= 3.24.0).
  '@smithy/smithy-client': '4.12.13',
  '@smithy/core': '3.23.17',
  '@smithy/middleware-stack': '4.2.14',
  '@smithy/node-http-handler': '4.7.8',
};

/**
 * Asserts the collected spans include one span per instrumented aws-sdk service. Each service is checked
 * with its own `expect` so a failure points at the specific service rather than the whole trace.
 */
function assertAwsServiceSpans(spans: SerializedStreamedSpanContainer['items']): void {
  const expectSpan = (
    label: string,
    expected: Record<string, unknown>,
    find?: (item: SerializedStreamedSpanContainer['items'][number]) => boolean,
  ): void => {
    const matches = spans.filter(item => item.name === expected.name);
    const span = find ? matches.find(find) : matches[0];
    expect(span, label).toMatchObject(expected);
  };

  const segmentSpan = spans.find(item => item.is_segment);

  expect(segmentSpan?.name).toBe('Test Transaction');

  // S3 - PutObject (success)
  expectSpan('S3.PutObject', {
    name: 'S3.PutObject',
    status: 'ok',
    attributes: expect.objectContaining({
      'sentry.origin': { value: RPC_ORIGIN, type: 'string' },
      'sentry.op': { value: 'rpc', type: 'string' },
      'rpc.system': { value: 'aws-api', type: 'string' },
      'rpc.method': { value: 'PutObject', type: 'string' },
      'rpc.service': { value: 'S3', type: 'string' },
      'cloud.region': { value: 'us-east-1', type: 'string' },
      'aws.s3.bucket': { value: 'ot-demo-test', type: 'string' },
      'sentry.kind': { value: 'client', type: 'string' },
    }),
  });

  // S3 - GetObject (success)
  expectSpan(
    'S3.GetObject (success)',
    {
      name: 'S3.GetObject',
      status: 'ok',
      attributes: expect.objectContaining({
        'sentry.op': { value: 'rpc', type: 'string' },
        'sentry.origin': { value: RPC_ORIGIN, type: 'string' },
        'rpc.method': { value: 'GetObject', type: 'string' },
        'rpc.service': { value: 'S3', type: 'string' },
        'aws.s3.bucket': { value: 'ot-demo-test', type: 'string' },
      }),
    },
    // Two spans share the name `S3.GetObject`; disambiguate by HTTP status code.
    item => item.attributes['http.response.status_code']?.value === 200,
  );

  // S3 - GetObject (errored, missing key)
  expectSpan(
    'S3.GetObject (error)',
    {
      name: 'S3.GetObject',
      status: 'error',
      attributes: expect.objectContaining({
        'sentry.op': { value: 'rpc', type: 'string' },
        'sentry.origin': { value: RPC_ORIGIN, type: 'string' },
        'rpc.method': { value: 'GetObject', type: 'string' },
        'rpc.service': { value: 'S3', type: 'string' },
      }),
    },
    item => item.attributes['http.response.status_code']?.value === 404,
  );

  // DynamoDB - PutItem
  expectSpan('DynamoDB.PutItem', {
    name: 'DynamoDB.PutItem',
    attributes: expect.objectContaining({
      'sentry.op': { value: 'db', type: 'string' },
      'sentry.origin': { value: DB_ORIGIN, type: 'string' },
      'rpc.method': { value: 'PutItem', type: 'string' },
      'rpc.service': { value: 'DynamoDB', type: 'string' },
      'db.system.name': { value: 'dynamodb', type: 'string' },
      'db.namespace': { value: 'my-table', type: 'string' },
      'db.operation.name': { value: 'PutItem', type: 'string' },
      'aws.dynamodb.table_names': { value: ['my-table'], type: 'array' },
    }),
  });

  // DynamoDB - Query
  expectSpan('DynamoDB.Query', {
    name: 'DynamoDB.Query',
    attributes: expect.objectContaining({
      'sentry.op': { value: 'db', type: 'string' },
      'sentry.origin': { value: DB_ORIGIN, type: 'string' },
      'rpc.method': { value: 'Query', type: 'string' },
      'db.operation.name': { value: 'Query', type: 'string' },
      'aws.dynamodb.count': { value: 1, type: 'integer' },
      'aws.dynamodb.scanned_count': { value: 1, type: 'integer' },
    }),
  });

  // SQS - SendMessage (producer)
  expectSpan('SQS SendMessage', {
    name: 'send my-queue',
    attributes: expect.objectContaining({
      'sentry.origin': { value: QUEUE_ORIGIN, type: 'string' },
      'sentry.op': { value: 'queue.publish', type: 'string' },
      'rpc.method': { value: 'SendMessage', type: 'string' },
      'rpc.service': { value: 'SQS', type: 'string' },
      'messaging.system': { value: 'aws_sqs', type: 'string' },
      'messaging.destination.name': { value: 'my-queue', type: 'string' },
      'url.full': { value: 'https://sqs.us-east-1.amazonaws.com/123456789012/my-queue', type: 'string' },
      'messaging.message.id': { value: 'message-id-1', type: 'string' },
      'sentry.kind': { value: 'producer', type: 'string' },
    }),
  });

  // SQS - ReceiveMessage (consumer)
  expectSpan('SQS ReceiveMessage', {
    name: 'receive my-queue',
    attributes: expect.objectContaining({
      'sentry.origin': { value: QUEUE_ORIGIN, type: 'string' },
      'sentry.op': { value: 'queue.receive', type: 'string' },
      'rpc.method': { value: 'ReceiveMessage', type: 'string' },
      'messaging.system': { value: 'aws_sqs', type: 'string' },
      'messaging.operation.type': { value: 'receive', type: 'string' },
      'messaging.batch.message_count': { value: 1, type: 'integer' },
      'sentry.kind': { value: 'consumer', type: 'string' },
    }),
  });

  // SNS - Publish (producer)
  expectSpan('SNS Publish', {
    name: 'send my-topic',
    attributes: expect.objectContaining({
      'sentry.origin': { value: QUEUE_ORIGIN, type: 'string' },
      'rpc.method': { value: 'Publish', type: 'string' },
      'rpc.service': { value: 'SNS', type: 'string' },
      'messaging.system': { value: 'aws.sns', type: 'string' },
      'sentry.op': { value: 'queue.publish', type: 'string' },
      'messaging.destination': { value: 'my-topic', type: 'string' },
      'aws.sns.topic.arn': { value: 'arn:aws:sns:us-east-1:123456789012:my-topic', type: 'string' },
      'sentry.kind': { value: 'producer', type: 'string' },
    }),
  });

  // The ARN suffix is a per-device id, so the streamed name drops the destination.
  expectSpan('SNS Publish (platform endpoint)', {
    name: 'send',
    attributes: expect.objectContaining({
      'rpc.method': { value: 'Publish', type: 'string' },
      'rpc.service': { value: 'SNS', type: 'string' },
      'sentry.op': { value: 'queue.publish', type: 'string' },
      'messaging.destination': { value: 'endpoint/GCM/myapp/5e3e9847-3183-3f18-a7e8-671c3a57d4b3', type: 'string' },
      'messaging.destination.name': {
        value: 'arn:aws:sns:us-east-1:123456789012:endpoint/GCM/myapp/5e3e9847-3183-3f18-a7e8-671c3a57d4b3',
        type: 'string',
      },
    }),
  });

  // Lambda - Invoke
  expectSpan('Lambda Invoke', {
    name: 'my-function Invoke',
    attributes: expect.objectContaining({
      'sentry.op': { value: 'rpc', type: 'string' },
      'sentry.origin': { value: RPC_ORIGIN, type: 'string' },
      'rpc.method': { value: 'Invoke', type: 'string' },
      'rpc.service': { value: 'Lambda', type: 'string' },
      'faas.invoked_name': { value: 'my-function', type: 'string' },
      'faas.invoked_provider': { value: 'aws', type: 'string' },
      'faas.invocation_id': { value: 'request-id-1', type: 'string' },
    }),
  });

  // Kinesis - PutRecord
  expectSpan('Kinesis.PutRecord', {
    name: 'Kinesis.PutRecord',
    status: 'ok',
    attributes: expect.objectContaining({
      'sentry.op': { value: 'rpc', type: 'string' },
      'sentry.origin': { value: RPC_ORIGIN, type: 'string' },
      'rpc.method': { value: 'PutRecord', type: 'string' },
      'rpc.service': { value: 'Kinesis', type: 'string' },
      'aws.kinesis.stream.name': { value: 'my-stream', type: 'string' },
    }),
  });

  // SecretsManager - GetSecretValue
  expectSpan('SecretsManager.GetSecretValue', {
    name: 'SecretsManager.GetSecretValue',
    attributes: expect.objectContaining({
      'sentry.op': { value: 'rpc', type: 'string' },
      'sentry.origin': { value: RPC_ORIGIN, type: 'string' },
      'rpc.method': { value: 'GetSecretValue', type: 'string' },
      'rpc.service': { value: 'SecretsManager', type: 'string' },
      'aws.secretsmanager.secret.arn': {
        value: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:my-secret-abc',
        type: 'string',
      },
    }),
  });

  // StepFunctions - StartExecution
  expectSpan('StepFunctions.StartExecution', {
    name: 'SFN.StartExecution',
    attributes: expect.objectContaining({
      'sentry.op': { value: 'rpc', type: 'string' },
      'sentry.origin': { value: RPC_ORIGIN, type: 'string' },
      'rpc.method': { value: 'StartExecution', type: 'string' },
      'rpc.service': { value: 'SFN', type: 'string' },
      'aws.step_functions.state_machine.arn': {
        value: 'arn:aws:states:us-east-1:123456789012:stateMachine:my-state-machine',
        type: 'string',
      },
    }),
  });
}

describe('awsIntegration', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  describe.each([
    { label: 'latest', additionalDependencies: undefined },
    { label: 'v3.1041.0 (@smithy/middleware-stack)', additionalDependencies: LEGACY_AWS_SDK_DEPENDENCIES },
    { label: 'v3.600.0 (@smithy/smithy-client v3)', additionalDependencies: awsClients('3.600.0') },
    {
      label: 'v3.300.0 (@aws-sdk/smithy-client)',
      // The scenario mocks the JSON protocol, which the SQS client doesn't use in 3.300.0.
      additionalDependencies: { ...awsClients('3.300.0'), '@aws-sdk/client-sqs': '3.600.0' },
    },
  ])('aws-sdk $label', ({ additionalDependencies }) => {
    createEsmAndCjsTests(
      __dirname,
      'scenario.mjs',
      'instrument.mjs',
      (createTestRunner, test) => {
        test('auto-instruments aws-sdk service operations', { timeout: 90_000 }, async () => {
          const runner = createTestRunner().ignore('event');
          const spansPromise = runner.collectStreamedSpansUntilSegment('Test Transaction');

          await runner.start().completed();

          assertAwsServiceSpans(await spansPromise);
        });
      },
      { additionalDependencies },
    );
  });
});
