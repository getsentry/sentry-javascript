import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment, getSpanOp, waitForError } from '@sentry-internal/test-utils';

test('should create AI spans with correct attributes and error linking', async ({ page }) => {
  const spansPromise = collectStreamedSpansUntilSegment(
    'nextjs-15',
    'GET /ai-error-test',
    span => getSpanOp(span) === 'gen_ai.invoke_agent',
  );

  const errorEventPromise = waitForError('nextjs-15', errorEvent => {
    return !!errorEvent.exception?.values?.[0]?.value?.includes('Tool call failed');
  });

  await page.goto('/ai-error-test');

  const spans = await spansPromise;
  const errorEvent = await errorEventPromise;

  const segmentSpan = spans.find(span => span.is_segment);
  const toolSpans = spans.filter(span => getSpanOp(span) === 'gen_ai.execute_tool');

  expect(spans.filter(span => getSpanOp(span) === 'gen_ai.invoke_agent')).toHaveLength(1);
  expect(spans.filter(span => getSpanOp(span) === 'gen_ai.generate_content')).toHaveLength(1);
  expect(toolSpans).toHaveLength(1);
  expect(toolSpans[0]?.status).toBe('error');

  // Verify error is linked to the same trace as the segment span
  expect(errorEvent.contexts?.trace?.trace_id).toBe(segmentSpan?.trace_id);
});
