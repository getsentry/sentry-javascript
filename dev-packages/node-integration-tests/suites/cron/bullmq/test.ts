import type { Event, SerializedCheckIn } from '@sentry/core';
import { afterAll, describe, expect } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests, describeWithDockerCompose } from '../../../utils/runner';

describeWithDockerCompose('bullmq job scheduler check-ins', { workingDirectory: [__dirname] }, () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  // The workspace has the latest BullMQ 5. Also run the oldest version with job schedulers and BullMQ 6.
  describe.each([
    ['BullMQ 5', undefined],
    ['BullMQ 5.16.0', { bullmq: '5.16.0' }],
    ['BullMQ 6', { bullmq: '6.7.5' }],
  ])('%s', (_, additionalDependencies) => {
    createEsmAndCjsTests(
      __dirname,
      'scenario.mjs',
      'instrument.mjs',
      (createRunner, test) => {
        test('sends check-ins with the job scheduler schedule', { timeout: 90_000 }, async () => {
          const checkIns: SerializedCheckIn[] = [];
          const errors: Event[] = [];
          await createRunner()
            .unordered()
            .expectN(10, { check_in: checkIn => void checkIns.push(checkIn) })
            .expect({ event: event => void errors.push(event) })
            .start()
            .completed();

          const bySlug = (slug: string): SerializedCheckIn[] =>
            checkIns.filter(checkIn => checkIn.monitor_slug === slug);
          const everyCheckIns = bySlug('crons-every-scheduler');
          const patternCheckIns = bySlug('crons-pattern-scheduler');
          const retryCheckIns = bySlug('crons-retry-scheduler');
          const sandboxedCheckIns = bySlug('crons-sandboxed-sandboxed-scheduler');
          const everyConfig = { schedule: { type: 'interval', value: 5, unit: 'minute' } };
          const patternConfig = { schedule: { type: 'crontab', value: '0 9 * * 1-5' }, timezone: 'Europe/Vienna' };
          const retryConfig = { schedule: { type: 'interval', value: 10, unit: 'minute' } };

          expect(new Set(checkIns.map(checkIn => checkIn.monitor_slug))).toEqual(
            new Set([
              'crons-every-scheduler',
              'crons-pattern-scheduler',
              'crons-retry-scheduler',
              'crons-sandboxed-sandboxed-scheduler',
            ]),
          );
          // The second run is the iteration the worker created after the first.
          expect(everyCheckIns).toEqual([
            expect.objectContaining({ status: 'in_progress', release: '1.0', monitor_config: everyConfig }),
            expect.objectContaining({
              status: 'ok',
              check_in_id: everyCheckIns[0]?.check_in_id,
              duration: expect.any(Number),
              monitor_config: everyConfig,
            }),
            expect.objectContaining({ status: 'in_progress', monitor_config: everyConfig }),
            expect.objectContaining({ status: 'ok', check_in_id: everyCheckIns[2]?.check_in_id }),
          ]);
          expect(everyCheckIns[2]?.check_in_id).not.toBe(everyCheckIns[0]?.check_in_id);
          expect(patternCheckIns).toEqual([
            expect.objectContaining({ status: 'in_progress', release: '1.0', monitor_config: patternConfig }),
            expect.objectContaining({
              status: 'error',
              check_in_id: patternCheckIns[0]?.check_in_id,
              duration: expect.any(Number),
              monitor_config: patternConfig,
            }),
          ]);
          // The retry closes the first attempt's check-in, and Sentry measures its duration.
          const retryCheckInId = retryCheckIns[0]?.check_in_id;
          expect(retryCheckIns).toEqual([
            expect.objectContaining({
              status: 'in_progress',
              check_in_id: retryCheckInId,
              monitor_config: retryConfig,
            }),
            expect.objectContaining({ status: 'ok', check_in_id: retryCheckInId, monitor_config: retryConfig }),
          ]);
          expect(retryCheckIns[1]).not.toHaveProperty('duration');

          // Without BullMQTelemetry, each run gets its own trace, and the last failed attempt's error is captured.
          const traceOf = (checkIn: SerializedCheckIn | undefined): string | undefined =>
            checkIn?.contexts?.trace?.trace_id;
          expect(traceOf(everyCheckIns[1])).toBe(traceOf(everyCheckIns[0]));
          expect(traceOf(everyCheckIns[3])).toBe(traceOf(everyCheckIns[2]));
          expect(traceOf(everyCheckIns[2])).not.toBe(traceOf(everyCheckIns[0]));
          expect(traceOf(retryCheckIns[1])).toBe(traceOf(retryCheckIns[0]));
          expect(traceOf(patternCheckIns[1])).toBe(traceOf(patternCheckIns[0]));
          expect(errors).toHaveLength(1);
          expect(errors[0]?.exception?.values?.[0]).toMatchObject({
            value: 'Error in scheduled job',
            mechanism: { type: 'auto.function.bullmq', handled: false },
          });
          expect(errors[0]?.contexts?.trace?.trace_id).toBe(traceOf(patternCheckIns[0]));
          expect(sandboxedCheckIns).toEqual([
            expect.objectContaining({ status: 'in_progress', monitor_config: everyConfig }),
            expect.objectContaining({ status: 'ok', check_in_id: sandboxedCheckIns[0]?.check_in_id }),
          ]);
        });
      },
      { additionalDependencies, copyPaths: ['processor.cjs'] },
    );
  });

  createEsmAndCjsTests(__dirname, 'scenario-telemetry.mjs', 'instrument-tracing.mjs', (createRunner, test) => {
    test.each([
      ['with autorun', 'true'],
      ['with a later run()', 'false'],
    ])(
      'sends one check-in pair per run in the job trace with BullMQTelemetry, %s',
      { timeout: 60_000 },
      async (_, autorun) => {
        const checkIns: SerializedCheckIn[] = [];
        const errors: Event[] = [];
        const runner = createRunner()
          .withEnv({ AUTORUN: autorun })
          .unordered()
          .expectN(4, { check_in: checkIn => void checkIns.push(checkIn) })
          .expect({ event: event => void errors.push(event) });
        const spansByJob = ['ok-job', 'failing-job'].map(jobName =>
          runner.collectStreamedSpans(spans =>
            spans.some(
              span =>
                span.is_segment &&
                span.name === 'process crons-telemetry' &&
                span.attributes['messaging.bullmq.job.name']?.value === jobName,
            ),
          ),
        );

        await runner.start().completed();

        const [okSpans, failingSpans] = await Promise.all(spansByJob);
        const okSegment = okSpans!.find(span => span.is_segment)!;
        const failingSegment = failingSpans!.find(span => span.is_segment)!;

        expect(okSegment.status).toBe('ok');
        expect(failingSegment.status).toBe('error');
        expect(okSpans!.some(span => span.name === 'work ok-job' && span.parent_span_id === okSegment.span_id)).toBe(
          true,
        );
        expect(
          failingSpans!.some(
            span => span.name === 'work failing-job' && span.parent_span_id === failingSegment.span_id,
          ),
        ).toBe(true);

        const summary = (slug: string): unknown =>
          checkIns
            .filter(checkIn => checkIn.monitor_slug === slug)
            .map(checkIn => ({
              status: checkIn.status,
              check_in_id: checkIn.check_in_id,
              trace_id: checkIn.contexts?.trace?.trace_id,
            }));
        const okCheckInId = checkIns.find(
          checkIn => checkIn.monitor_slug === 'crons-telemetry-ok-scheduler',
        )?.check_in_id;
        const failingCheckInId = checkIns.find(
          checkIn => checkIn.monitor_slug === 'crons-telemetry-failing-scheduler',
        )?.check_in_id;

        expect(summary('crons-telemetry-ok-scheduler')).toEqual([
          { status: 'in_progress', check_in_id: okCheckInId, trace_id: okSegment.trace_id },
          { status: 'ok', check_in_id: okCheckInId, trace_id: okSegment.trace_id },
        ]);
        expect(summary('crons-telemetry-failing-scheduler')).toEqual([
          { status: 'in_progress', check_in_id: failingCheckInId, trace_id: failingSegment.trace_id },
          { status: 'error', check_in_id: failingCheckInId, trace_id: failingSegment.trace_id },
        ]);

        expect(errors).toHaveLength(1);
        expect(errors[0]?.exception?.values?.[0]?.value).toBe('Error in scheduled job');
        expect(errors[0]?.contexts?.trace?.trace_id).toBe(failingSegment.trace_id);
      },
    );
  });
});
