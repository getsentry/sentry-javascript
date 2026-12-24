import type { BullMQTelemetry } from '@sentry/node';
import type { Telemetry } from 'bullmq';
import { expectTypeOf, it } from 'vitest';

it("is assignable to BullMQ's Telemetry type", () => {
  expectTypeOf<BullMQTelemetry>().toExtend<Telemetry>();
});
