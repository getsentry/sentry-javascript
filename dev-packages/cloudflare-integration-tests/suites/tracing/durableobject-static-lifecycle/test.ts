import type { TransactionEvent } from '@sentry/core';
import { DB_OPERATION_NAME, DB_SYSTEM_NAME } from '@sentry/conventions/attributes';
import { DB } from '@sentry/conventions/op';
import { expect, it } from 'vitest';
import { createRunner } from '../../../runner';

it('sends storage operations as spans of the Durable Object transaction', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .unordered()
    .expect(envelope => {
      const transaction = envelope[1][0][1] as TransactionEvent;
      expect(transaction.type).toBe('transaction');
      expect(transaction.spans).toHaveLength(1);

      const putSpan = transaction.spans?.[0];
      expect(putSpan?.description).toBe('durable_object_storage_put');
      expect(putSpan?.op).toBe(DB);
      expect(putSpan?.parent_span_id).toBe(transaction.contexts?.trace?.span_id);
      expect(putSpan?.data[DB_SYSTEM_NAME]).toBe('cloudflare.durable_object.storage');
      expect(putSpan?.data[DB_OPERATION_NAME]).toBe('put');
    })
    .start(signal);

  await runner.makeRequest('get', '/storage');
  await runner.completed();
});

it('sends a transaction for an alarm in a new trace that links to the setAlarm trace', async ({ signal }) => {
  let setAlarmTransaction: TransactionEvent | undefined;
  let alarmTransaction: TransactionEvent | undefined;

  const runner = createRunner(__dirname)
    .unordered()
    .expect(envelope => {
      const transaction = envelope[1][0][1] as TransactionEvent;
      expect(transaction.spans?.map(span => span.description)).toEqual(['durable_object_storage_setAlarm']);
      setAlarmTransaction = transaction;
    })
    .expect(envelope => {
      const transaction = envelope[1][0][1] as TransactionEvent;
      expect(transaction.transaction).toBe('alarm');
      alarmTransaction = transaction;
    })
    .start(signal);

  await runner.makeRequest('get', '/set-alarm');
  await runner.completed();

  const setAlarmTrace = setAlarmTransaction?.contexts?.trace;
  const alarmTrace = alarmTransaction?.contexts?.trace;

  expect(alarmTrace?.op).toBe('function');
  expect(alarmTrace?.origin).toBe('auto.faas.cloudflare.durable_object');
  expect(alarmTrace?.trace_id).not.toBe(setAlarmTrace?.trace_id);
  expect(alarmTrace?.data?.['sentry.previous_trace']).toMatch(
    new RegExp(`^${setAlarmTrace?.trace_id}-[\\da-f]{16}-1$`),
  );
});
