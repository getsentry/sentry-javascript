import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  const { text } = await generateText({
    model: new MockLanguageModelV4({
      doGenerate: async () => ({
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 20, text: 20, reasoning: 0 },
        },
        content: [{ type: 'text', text: 'Paris' }],
        warnings: [],
      }),
    }),
    prompt: 'What is the capital of France?',
  });

  return NextResponse.json({ text });
}
