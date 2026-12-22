import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment, getSpanOp } from '@sentry-internal/test-utils';

test('should create AI spans with correct attributes', async ({ page }) => {
  const spansPromise = collectStreamedSpansUntilSegment(
    'nextjs-16',
    'GET /ai-test',
    // The last traced call of the page
    span =>
      getSpanOp(span) === 'gen_ai.invoke_agent' &&
      String(span.attributes['gen_ai.output.messages']?.value).includes('Tool call completed!'),
  );

  await page.goto('/ai-test');

  const spans = await spansPromise;

  const pipelineSpans = spans.filter(span => getSpanOp(span) === 'gen_ai.invoke_agent');
  const generateSpans = spans.filter(span => getSpanOp(span) === 'gen_ai.generate_content');
  const toolSpans = spans.filter(span => getSpanOp(span) === 'gen_ai.execute_tool');

  // The page makes 4 calls, but the last one has telemetry disabled.
  expect(pipelineSpans).toHaveLength(3);
  expect(generateSpans).toHaveLength(3);
  expect(toolSpans).toHaveLength(1);

  const findPipelineSpan = (prompt: string) =>
    pipelineSpans.find(span => String(span.attributes['gen_ai.input.messages']?.value).includes(prompt));

  const firstPipelineSpan = findPipelineSpan('Where is the first span?');
  expect(firstPipelineSpan?.attributes['gen_ai.request.model']?.value).toBe('mock-model-id');
  expect(firstPipelineSpan?.attributes['gen_ai.output.messages']?.value).toContain('First span here!');
  expect(firstPipelineSpan?.attributes['gen_ai.usage.input_tokens']?.value).toBe(10);
  expect(firstPipelineSpan?.attributes['gen_ai.usage.output_tokens']?.value).toBe(20);

  const secondPipelineSpan = findPipelineSpan('Where is the second span?');
  expect(secondPipelineSpan?.attributes['gen_ai.output.messages']?.value).toContain('Second span here!');

  const thirdPipelineSpan = findPipelineSpan('What is the weather in San Francisco?');
  expect(thirdPipelineSpan?.attributes['gen_ai.usage.input_tokens']?.value).toBe(15);
  expect(thirdPipelineSpan?.attributes['gen_ai.usage.output_tokens']?.value).toBe(25);

  expect(toolSpans[0]?.attributes['gen_ai.tool.name']?.value).toBe('getWeather');
  expect(toolSpans[0]?.attributes['gen_ai.tool.call.id']?.value).toBe('call-1');
  expect(toolSpans[0]?.attributes['gen_ai.tool.call.arguments']?.value).toContain('San Francisco');
  expect(toolSpans[0]?.attributes['gen_ai.tool.call.result']?.value).toContain('Sunny, 72°F');

  // Verify results are displayed on the page
  const resultsText = await page.locator('#ai-results').textContent();
  expect(resultsText).toContain('First span here!');
  expect(resultsText).toContain('Second span here!');
  expect(resultsText).toContain('Tool call completed!');
  expect(resultsText).toContain('Third span here!');
});
