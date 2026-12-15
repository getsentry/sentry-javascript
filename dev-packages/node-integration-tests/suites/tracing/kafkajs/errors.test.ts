import type { TransactionEvent } from '@sentry/core';
import { afterAll, expect } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests, describeWithDockerCompose } from '../../../utils/runner';

const producerOrigin = 'auto.queue.kafkajs.producer';
describeWithDockerCompose('kafkajs', { workingDirectory: [__dirname, 'docker', 'errors'] }, () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(__dirname, 'scenario-error.mjs', 'instrument.mjs', (createRunner, test) => {
    test('marks the producer span as errored when a send fails', { timeout: 90_000 }, async () => {
      await createRunner()
        .withEnv({ KAFKA_PORT: '9094' })
        .expect({
          transaction: (transaction: TransactionEvent) => {
            expect(transaction.transaction).toBe('send invalid topic name');
            expect(transaction.contexts?.trace).toMatchObject(
              expect.objectContaining({
                op: 'queue.publish',
                status: 'internal_error',
                data: expect.objectContaining({
                  'messaging.system': 'kafka',
                  'messaging.destination.name': 'invalid topic name',
                  'sentry.kind': 'producer',
                  'sentry.op': 'queue.publish',
                  'sentry.origin': producerOrigin,
                  'error.type': 'KafkaJSNonRetriableError',
                }),
              }),
            );
          },
        })
        .start()
        .completed();
    });
  });
});
