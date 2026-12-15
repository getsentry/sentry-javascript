import {
  DB_CONNECTION_STRING,
  DB_NAMESPACE,
  DB_SYSTEM_NAME,
  DB_USER,
  SENTRY_ENVIRONMENT,
  SENTRY_IS_LOCALHOST,
  SENTRY_KIND,
  SENTRY_OP,
  SENTRY_RELEASE,
  SENTRY_SDK_NAME,
  SENTRY_SDK_VERSION,
  SENTRY_SEGMENT_ID,
  SENTRY_SEGMENT_NAME,
  SENTRY_TRACE_LIFECYCLE,
  SERVER_ADDRESS,
  SERVER_PORT,
} from '@sentry/conventions/attributes';
import { DB } from '@sentry/conventions/op';
import { expect } from 'vitest';
import { EXPECTED_SDK_NAME } from '../../../utils';

export const COMMON_DB_ATTRIBUTES = {
  [SENTRY_IS_LOCALHOST]: { type: 'boolean', value: false },
  [DB_CONNECTION_STRING]: { type: 'string', value: expect.stringMatching(/^postgresql:\/\/localhost:\d+\/tests$/) },
  [DB_NAMESPACE]: { type: 'string', value: 'tests' },
  [DB_SYSTEM_NAME]: { type: 'string', value: 'postgresql' },
  [DB_USER]: { type: 'string', value: 'test' },
  [SERVER_ADDRESS]: { type: 'string', value: 'localhost' },
  [SERVER_PORT]: { type: 'integer', value: expect.any(Number) },
  [SENTRY_KIND]: { type: 'string', value: 'client' },
  [SENTRY_ENVIRONMENT]: { type: 'string', value: 'production' },
  [SENTRY_OP]: { type: 'string', value: DB },
  [SENTRY_RELEASE]: { type: 'string', value: '1.0' },
  [SENTRY_SDK_NAME]: { type: 'string', value: EXPECTED_SDK_NAME },
  [SENTRY_SDK_VERSION]: { type: 'string', value: expect.any(String) },
  [SENTRY_SEGMENT_ID]: { type: 'string', value: expect.stringMatching(/^[\da-f]{16}$/) },
  [SENTRY_SEGMENT_NAME]: { type: 'string', value: 'Test Transaction' },
  [SENTRY_TRACE_LIFECYCLE]: { type: 'string', value: 'stream' },
};

export const COMMON_SPAN_FIELDS = {
  end_timestamp: expect.any(Number),
  is_segment: false,
  parent_span_id: expect.stringMatching(/^[\da-f]{16}$/),
  span_id: expect.stringMatching(/^[\da-f]{16}$/),
  start_timestamp: expect.any(Number),
  trace_id: expect.stringMatching(/^[\da-f]{32}$/),
};
export const QUERY_ORIGIN = 'auto.db.postgres';
